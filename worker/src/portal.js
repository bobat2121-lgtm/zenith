// Portal (phase 3): the router for /p/* and /s/*, served by zenith-core.
//   /s/*            public install files (portal-static.js), no auth
//   /p/login        sign-in form (GET) and POST sign-in, session mode only
//   /p/logout       POST, clears the session (Access mode: the Access logout)
//   everything else under /p goes through the one gate (portal-auth.js portalAuth)
//   before any route is looked at, so an unauthenticated probe learns nothing.
// Every path the portal serves is listed in ROUTES; a part that adds a path adds
// its ROUTES entry in the same change, and the auth walk (test/portal-auth.test.js)
// sweeps every entry without credentials. A view is
// async (vctx) -> { title, active, body, status? }, see portal-stub.js.
// Handlers that live in index.js, tuning.js or auxiliary.js arrive through deps
// (feedback, auxFeedback, tickers, muted, ctx), so no portal module imports them.
import { WORKSPACE_ROLES, portalAuth, portalMode, whoForPortal, principalFor, mintSession, sessionSetCookie, sessionClearCookie, createPairing, redeemPairing, cleanCode } from "./portal-auth.js";
import { loginLimitOn, reserveTry, giveBackTry, redeemCode } from "./portal-codes.js";
import { sameOrigin, parseLabelBody } from "./mobile.js";
import { addBriefLines } from "./current-lines.js";
import { tokenMatches } from "./lib.js";
import { labelFor } from "./score-bands.js";
import { fmtEt, etToUtc } from "./et.js";
import { html, safeReturn, TICKER_RE } from "./portal-html.js";
import { htmlResponse, messagePage, errorPage, newNonce, portalHeaders } from "./portal-shell.js";
import { pageFor } from "./portal-look.js"; // the page template of the look in force (switch LOOK)
import { SUPPORT_ROLE, SUPPORT_REFUSED, withNotices, writeRefused } from "./portal-notice.js"; // the support bar and the setup line
import { lookOn, openingOn } from "./look-mode.js";
import { staticResponse } from "./portal-static.js";
import { stub } from "./portal-stub.js";
import { companiesView } from "./portal-segment.js"; // the company index with the segment filter
import { todayView } from "./portal-today.js";
import { searchView } from "./portal-search.js";
import { companyView } from "./portal-company.js";
import { competitorsPage, industryPage, rarePage } from "./views-page.js";
import { briefView } from "./portal-brief.js";
import { pushRoute, pushOn } from "./push-routes.js";
import { alertsView } from "./portal-alerts.js"; // Phone alerts settings (/p/alerts), only while push is on
import { itemView } from "./portal-item.js";
import { archiveView } from "./portal-archive.js";
import { recsView } from "./portal-recs.js";
import { ownerScale } from "./portal-grade.js";
import { coverageView, auxView } from "./portal-feed.js";
import { logoRoute } from "./portal-logo.js"; // Eclipse: approved logos (GET /p/logo, /p/logo/<key>), reads only
// Earnings summaries (switch EARNINGS): the list and event pages; the read and action handlers arrive as deps.earnings.
import { earningsView } from "./portal-earnings.js";
import { earningsOn } from "./earnings-mode.js";
// The Ask tab (switch ASK): its reads and its two POST handlers (ask-send.js, ask-change.js) arrive as deps.ask.
import { askView } from "./portal-ask.js";
import { askOn } from "./ask-mode.js";
import { outagesView } from "./portal-outages.js"; // the news sources that are out (switch OUTAGE_LIST)
import { outageListOn } from "./outage-list.js";

// One line per view; each later part replaces its own line (and adds one import).
export const VIEWS = {
  coverage: coverageView,
  aux: auxView,
  today: todayView,
  companies: companiesView,
  company: companyView,
  competitors: competitorsPage,
  industry: industryPage,
  rare: rarePage,
  search: searchView,
  brief: briefView,
  item: itemView,
  archive: archiveView,
  recs: recsView,
  earnings: earningsView,
  alerts: alertsView,
  ask: askView,
  outages: outagesView,
};

// Every path the portal serves: { method, path } plus how it is handled. A path
// ending in "/:ticker" matches one more path segment.
export const ROUTES = [
  { method: "GET", path: "/p", redirect: "coverage" },
  { method: "GET", path: "/p/coverage", view: "coverage" },
  { method: "GET", path: "/p/aux", view: "aux" },
  { method: "GET", path: "/p/today", view: "today" },
  { method: "GET", path: "/p/c", view: "companies" },
  { method: "GET", path: "/p/c/:ticker", view: "company" },
  { method: "GET", path: "/p/competitors", view: "competitors" },
  { method: "GET", path: "/p/industry", view: "industry" },
  { method: "GET", path: "/p/rare", view: "rare" },
  { method: "GET", path: "/p/search", view: "search" },
  { method: "GET", path: "/p/brief", view: "brief" },
  { method: "GET", path: "/p/item", view: "item" },
  { method: "GET", path: "/p/archive", view: "archive" },
  { method: "GET", path: "/p/recs", view: "recs" },
  { method: "GET", path: "/p/earnings", view: "earnings", earnings: "page" },
  { method: "GET", path: "/p/alerts", view: "alerts", alerts: true },
  { method: "GET", path: "/p/ask", view: "ask", ask: "page" },
  { method: "GET", path: "/p/outages", view: "outages", outages: true },
  { method: "GET", path: "/p/logo", logo: true },
  { method: "GET", path: "/p/logo/:key", logo: true },
  { method: "POST", path: "/p/api/feedback", api: "coverage" },
  { method: "POST", path: "/p/api/aux-feedback", api: "aux" },
  { method: "POST", path: "/p/api/label-remove", remove: true }, // LABEL_REMOVE: the Remove label control (label-remove.js)
  { method: "POST", path: "/p/api/recs/decide", recs: "decide" },
  { method: "POST", path: "/p/api/earnings", earnings: "action" },
  { method: "POST", path: "/p/api/ask", ask: "submit" },
  { method: "POST", path: "/p/api/ask/change", ask: "change" },
  { method: "GET", path: "/p/api/push/key", push: "key" },
  { method: "POST", path: "/p/api/push/subscribe", push: "subscribe" },
  { method: "POST", path: "/p/api/push/state", push: "state" },
  { method: "POST", path: "/p/api/push/prefs", push: "prefs" },
  { method: "POST", path: "/p/api/push/test", push: "test" },
  { method: "POST", path: "/p/api/push/unsubscribe", push: "unsubscribe" },
  { method: "GET", path: "/p/login", open: "login" },
  { method: "POST", path: "/p/login", open: "login" },
  { method: "POST", path: "/p/logout", open: "logout" },
  { method: "GET", path: "/p/pair", pair: true },
  { method: "POST", path: "/p/pair", pair: true },
];
const pathOf = (key) => ROUTES.find((r) => r.view === key || r.open === key).path;
// A fresh sign-in lands on the first tab (portal-shell.js HOME, the Coverage path).
const LANDING = () => pathOf("coverage");
const LOGIN = () => pathOf("login");
const ACCESS_LOGOUT = "/cdn-cgi/access/logout";

function matchRoutes(path) {
  const hits = [];
  for (const r of ROUTES) {
    const i = r.path.indexOf("/:");
    if (i < 0) {
      if (r.path === path) hits.push({ r, param: null });
      continue;
    }
    const base = r.path.slice(0, i + 1);
    const rest = path.startsWith(base) ? path.slice(base.length) : "";
    if (rest && !rest.includes("/")) hits.push({ r, param: rest });
  }
  return hits;
}

// --- Responses ----------------------------------------------------------------------
const jsonP = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: portalHeaders(null, { "content-type": "application/json; charset=utf-8", ...extra }) });
const forbiddenJson = () => jsonP({ error: "forbidden" }, 403);
const redirect = (location, status = 303, extra = {}) => new Response(null, { status, headers: portalHeaders(null, { location, ...extra }) });
// draw: the page template (pageFor(env)), here and in every page below.
const notFound = (draw) => messagePage("Not found", "Not found.", 404, { draw });
const notAllowed = (allow, draw) => messagePage("Not allowed", "Method not allowed.", 405, { extra: { allow }, draw });
const unsupported = () => jsonP({ error: "content-type must be application/json or application/x-www-form-urlencoded" }, 415);

// A handler's JSON response with the portal headers added.
async function withPortalHeaders(res) {
  const headers = portalHeaders(null, { "content-type": res.headers.get("content-type") || "application/json; charset=utf-8" });
  return new Response(await res.text(), { status: res.status, headers });
}

const contentType = (request) => {
  const t = (request.headers.get("content-type") || "").toLowerCase();
  if (t.startsWith("application/json")) return "json";
  if (t.startsWith("application/x-www-form-urlencoded")) return "form";
  return null;
};

async function readBody(request, kind) {
  try {
    const raw = kind === "form" ? Object.fromEntries(await request.formData()) : await request.json();
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
}

// --- View counter -------------------------------------------------------------------
// client from the User-Agent, classified here and discarded: phone (iPhone, or
// Android with Mobile), phone_home (a phone opened from the home-screen icon,
// src=home), tablet (iPad, other Android), desktop (anything else).
export function clientClass(ua, url) {
  const s = String(ua || "");
  if (/iPhone/.test(s) || (/Android/.test(s) && /Mobile/.test(s))) return url?.searchParams?.get("src") === "home" ? "phone_home" : "phone";
  if (/iPad|Android/.test(s)) return "tablet";
  return "desktop";
}

let countWarned = false;
// One portal_views upsert per successful GET render. Never throws; a zenith-db
// without the table (before its migration) only logs once per isolate.
export async function countView(env, { view, client, via, now = Date.now() }) {
  try {
    const t = new Date(now).toISOString();
    await env.DB.prepare(
      `INSERT INTO portal_views (universe_id, day, view, client, via, n, first_at, last_at) VALUES ('u1', ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (universe_id, day, view, client, via) DO UPDATE SET n = n + 1, last_at = excluded.last_at`,
    ).bind(t.slice(0, 10), view, client, via, t, t).run();
  } catch {
    if (!countWarned) { countWarned = true; console.warn("portal view count unavailable"); }
  }
}

function scheduleCount(env, deps, entry) {
  const p = countView(env, entry);
  if (deps.ctx && typeof deps.ctx.waitUntil === "function") { deps.ctx.waitUntil(p); return null; }
  return p;
}

// --- Sign-in, sign-out and pairing ----------------------------------------------------
// In an analyst's copy (copy is its id) the page takes a one-time code only, and the code field is checked against
// portal-codes.js; everywhere else it takes the app token or a pairing code.
function loginPage(draw, status = 200, note = "", { copy = null, extra = {} } = {}) {
  const nonce = newNonce();
  const body = copy ? html`${note ? html`<p role="alert">${note}</p>` : ""}
<form class="signin" method="post" action="${LOGIN()}"><label>Enter the one-time code you were given <input type="text" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="20" required></label><button type="submit">Sign in</button></form>`
    : html`${note ? html`<p role="alert">${note}</p>` : ""}
<form class="signin" method="post" action="${LOGIN()}"><label>App token <input type="password" name="token" autocomplete="current-password" required></label><button type="submit">Sign in</button></form>
<h2>Or a pairing code</h2>
<form class="signin" method="post" action="${LOGIN()}"><label>Pairing code <input type="text" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="20" required></label><button type="submit">Sign in</button></form>
<p class="empty">Make a pairing code on a device that is already signed in (Pair a device).</p>`;
  return htmlResponse(draw({ title: "Sign in", body, nonce, bare: true }), nonce, status, extra);
}

// LOGIN_LIMIT=on: the visitor is over the limit. The page is the same for a right and a wrong answer.
function tooManyTries(draw, seconds, copy) {
  const min = Math.ceil(seconds / 60);
  return loginPage(draw, 429, `Too many tries. Wait ${min} ${min === 1 ? "minute" : "minutes"}, then try again.`, { copy, extra: { "retry-after": String(seconds) } });
}

async function login(request, env, url, mode, now, copy, draw) {
  if (mode !== "session") return notFound(draw);
  if (request.method === "GET" || request.method === "HEAD") return loginPage(draw, 200, "", { copy });
  if (request.method !== "POST") return notAllowed("GET, HEAD, POST", draw);
  if (!sameOrigin(request, url)) return loginPage(draw, 403, "Not signed in.", { copy });
  if (contentType(request) !== "form") return messagePage("Sign in", "Not signed in: send the sign-in form.", 415, { draw });
  const form = await readBody(request, "form");
  const token = typeof form?.token === "string" ? form.token : "";
  const code = typeof form?.code === "string" ? form.code : "";
  // LOGIN_LIMIT=on: a try is reserved before anything is compared; an empty form is not a try. If the limit's tables
  // cannot be reached, a copy refuses and any other Worker signs in as it does without the limit.
  const limited = loginLimitOn(env);
  const unavailable = () => messagePage("Sign in", "Sign-in is not available right now. Try again in a few minutes.", 503, { draw });
  let held = null;
  if (limited && (token || cleanCode(code))) {
    try {
      held = await reserveTry(env, request, now);
    } catch {
      console.warn("portal sign-in limit unavailable");
      if (copy) return unavailable();
    }
    if (held && !held.ok) return tooManyTries(draw, held.retry_after, copy);
  }
  let ok;
  if (token) ok = tokenMatches(token, env.APP_TOKEN);
  else if (!code) ok = false;
  else if (!copy) ok = await redeemPairing(env, code, now);
  else {
    // A copy takes a code only while its tries are limited.
    try { ok = limited && (await redeemCode(env, code, now)); } catch { console.warn("portal codes unavailable"); return unavailable(); }
  }
  if (!ok) return loginPage(draw, 403, "Not signed in.", { copy });
  if (held) await giveBackTry(env, held);
  return redirect(LANDING(), 303, { "set-cookie": sessionSetCookie(await mintSession(env, now)) });
}

function logout(request, url, mode, draw) {
  if (request.method !== "POST") return notAllowed("POST", draw);
  if (mode === "off" || !sameOrigin(request, url)) return forbiddenJson();
  if (mode === "access") return redirect(ACCESS_LOGOUT, 303);
  return redirect(LOGIN(), 303, { "set-cookie": sessionClearCookie() });
}

async function pair(request, env, url, auth, deps, now) {
  const { draw } = deps;
  if (auth.mode !== "session") return notFound(draw);
  const nonce = newNonce();
  const drawn = noted(deps, await silentOf(deps, now));
  const done = (body) => htmlResponse(drawn({ title: "Pair a device", active: "", body, nonce, mode: auth.mode, recs: deps.recsOn === true,
    earnings: earningsOn(env), ...(askOn(env) ? { ask: true } : {}), ...(lookOn(env) && pushOn(env) ? { alerts: true } : {}), ...(openingOn(env) ? { opening: "seen" } : {}) }), nonce);
  if (request.method !== "POST") {
    const res = done(html`<p>A pairing code signs in one more device (for example this phone's home-screen app). It works once, for 10 minutes.</p>
<form class="pair" method="post" action="${ROUTES.find((x) => x.pair).path}"><button type="submit">Make a pairing code</button></form>`);
    const p = scheduleCount(env, deps, { view: "pair", client: clientClass(request.headers.get("user-agent"), url), via: auth.via, now });
    if (p) await p;
    return res;
  }
  if (!sameOrigin(request, url)) return forbiddenJson();
  if (contentType(request) !== "form") return unsupported();
  try {
    const { code, expires_at } = await createPairing(env, now);
    return done(html`<p>Enter this code on the other device's sign-in page:</p><p class="code">${code.slice(0, 5)} ${code.slice(5)}</p>
<p>Valid until ${fmtEt(expires_at, { day: false })}, one use.</p>`);
  } catch {
    console.error("portal view failed", "pair");
    return errorPage(undefined, draw);
  }
}

// --- Labels -------------------------------------------------------------------------
// Aux labels pass the fields POST /v1/aux/feedback reads, unchanged, so both routes
// answer every body alike (auxiliary.js auxFeedback validates). owner: OWNER_GRADES=on only; a present
// owner_score (not undefined, null or "") is passed on as well.
const auxLabelBody = (raw, owner = false) => {
  const body = { item_id: raw.item_id, label: raw.label };
  if (raw.note !== undefined) body.note = raw.note;
  if (raw.reason !== undefined) body.reason = raw.reason;
  if (owner === true && raw.owner_score !== undefined && raw.owner_score !== null && raw.owner_score !== "") body.owner_score = raw.owner_score;
  return body;
};

// OWNER_GRADES off, a native (no-JavaScript) Grade form: it posts owner_score with no label, as the panel's form has
// no label field. The label is the grade's own (score-bands.js labelFor, the label the panel script sends), and the
// grade itself is not passed on (off keeps labels only). A JSON body, a form with a label, or the switch on: as before.
function offFormLabel(raw, type, ownerOn) {
  if (type !== "form" || ownerOn === true || (raw.label !== undefined && raw.label !== null && raw.label !== "")) return raw;
  const v = String(raw.owner_score ?? "");
  const l = /^\s*\d{1,3}\s*$/.test(v) ? labelFor(Number(v)) : null;
  if (!l) return raw;
  const { owner_score: _drop, ...rest } = raw;
  return { ...rest, label: l };
}

async function label(kind, request, url, auth, deps) {
  const { draw } = deps;
  if (!sameOrigin(request, url)) return forbiddenJson();
  const type = contentType(request);
  if (!type) return unsupported();
  const read = await readBody(request, type);
  if (!read) return type === "form" ? messagePage("Not saved", "Not saved: unreadable form.", 400, { draw }) : jsonP({ error: "body must be JSON" }, 400);
  const raw = offFormLabel(read, type, deps.ownerOn);
  let body;
  if (kind === "coverage") {
    const parsed = parseLabelBody(raw, { owner: deps.ownerOn === true });
    if (parsed.error) return type === "form" ? messagePage("Not saved", `Not saved: ${parsed.error}.`, 400, { draw }) : jsonP({ error: parsed.error }, 400);
    body = parsed.body;
  } else {
    body = auxLabelBody(raw, deps.ownerOn === true);
  }
  const handler = kind === "coverage" ? deps.feedback : deps.auxFeedback;
  if (typeof handler !== "function") return jsonP({ error: "feedback unavailable" }, 500);
  let res;
  try {
    res = await handler(body, await whoForPortal(auth, request));
  } catch {
    console.error("portal view failed", kind === "coverage" ? "feedback" : "aux-feedback");
    return type === "form" ? errorPage(undefined, draw) : jsonP({ error: "not saved" }, 500);
  }
  if (type === "json") return withPortalHeaders(res);
  if (res.ok) return redirect(safeReturn(raw.return), 303);
  let err = `HTTP ${res.status}`;
  try { err = (await res.json()).error || err; } catch { /* keep */ }
  return messagePage("Not saved", `Not saved: ${err}`, res.status, { link: [safeReturn(raw.return), "Back"], draw });
}

// --- Remove label (LABEL_REMOVE, on unless "off") ------------------------------------
// The views that draw the Remove label control and carry its style and script, by view name (never by markup: the
// brief, competitors, industry and rare pages render the same cards and stay as they were). Company carries the style
// and script only: its rows hold no label (company.js), so it draws no server-side control, and a card there gets one
// only after the owner grades it in that page (REMOVE_SCRIPT).
export const REMOVE_VIEWS = Object.freeze(new Set(["coverage", "aux", "today", "search", "item", "company"]));
// POST /p/api/label-remove: same origin; off, 409 before the body is read. Form or JSON: { kind, item_id, ticker?,
// label?, shown_at?, return? } (shown_at: when the page was drawn; a second submit of one control is refused). The handler (label-remove.js removeLabel) arrives as deps.removeLabel; the portal never sends a
// feedback_id (its pages carry no label ids). A form gets 303 to its return place on success, else a short message page.
async function labelRemove(request, url, auth, deps) {
  const { draw } = deps;
  if (!sameOrigin(request, url)) return forbiddenJson();
  if (deps.removeOn !== true) return jsonP({ error: "label removal is off" }, 409);
  const type = contentType(request);
  if (!type) return unsupported();
  const raw = await readBody(request, type);
  if (!raw) return type === "form" ? messagePage("Not removed", "Not removed: unreadable form.", 400, { draw }) : jsonP({ error: "body must be JSON" }, 400);
  const back = safeReturn(raw.return);
  const kind = raw.kind === "aux" ? "aux" : raw.kind === "coverage" ? "coverage" : null;
  if (!kind) return type === "form" ? messagePage("Not removed", "Not removed: kind must be coverage or aux.", 400, { link: [back, "Back"], draw }) : jsonP({ error: "kind must be coverage or aux" }, 400);
  if (typeof deps.removeLabel !== "function") return jsonP({ error: "label removal unavailable" }, 500);
  const body = { item_id: raw.item_id };
  if (kind === "coverage" && raw.ticker !== undefined && raw.ticker !== null && raw.ticker !== "") body.ticker = raw.ticker;
  if (raw.label !== undefined && raw.label !== null && raw.label !== "") body.label = raw.label;
  if (raw.shown_at !== undefined && raw.shown_at !== null && raw.shown_at !== "") body.shown_at = raw.shown_at;
  let res;
  try {
    res = await deps.removeLabel(kind, body, await whoForPortal(auth, request));
  } catch {
    console.error("portal view failed", "label-remove");
    return type === "form" ? errorPage(undefined, draw) : jsonP({ error: "not removed" }, 500);
  }
  if (type === "json") return withPortalHeaders(res);
  if (res.ok) return redirect(back, 303);
  let err = `HTTP ${res.status}`;
  try { err = (await res.json()).error || err; } catch { /* keep */ }
  return messagePage("Not removed", `Not removed: ${err}`, res.status, { link: [back, "Back"], draw });
}

// --- Recommendation decisions (phase 4; dark: RECS=on) -------------------------------
// JSON bodies only. The handler (rec-decide.js recDecide) arrives as deps.recDecide; this file never
// imports it. With RECS off: 409 before the body is read, with no statement.
async function recsDecide(request, url, auth, deps) {
  if (!sameOrigin(request, url)) return forbiddenJson();
  if (deps.recsOn !== true) return jsonP({ error: "recommendations are off" }, 409);
  if (contentType(request) !== "json") return unsupported();
  if (typeof deps.recDecide !== "function") return jsonP({ error: "recommendations unavailable" }, 500);
  try {
    const body = await readBody(request, "json");
    return withPortalHeaders(await deps.recDecide(body, await whoForPortal(auth, request)));
  } catch {
    console.error("portal view failed", "recs-decide");
    return jsonP({ error: "not saved" }, 500);
  }
}

// --- Earnings owner actions (switch EARNINGS; the router answers an unknown path while it is off) -----------------
// JSON or a native form. The body passed on holds the allowed keys only: action, event_id and summary_id (integers
// when they read as one; anything else is passed as given and refused by the handler), url, kind, note, and call_at
// (JSON) or call_at_et (a form's datetime-local, read as New York wall time, sent as ISO). The handler
// (earnings-actions.js earningsAction) arrives as deps.earnings.action and records the portal channel.
const ACTION_KEYS = ["action", "url", "kind", "note"];
const asInt = (v) => (typeof v === "string" && /^\s*\d{1,15}\s*$/.test(v) ? Number(v) : v);
const ET_LOCAL = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/;
function earningsBody(raw, type) {
  const body = {};
  for (const k of ACTION_KEYS) if (raw[k] !== undefined) body[k] = raw[k];
  if (raw.event_id !== undefined) body.event_id = asInt(raw.event_id);
  if (raw.summary_id !== undefined) body.summary_id = asInt(raw.summary_id);
  if (type === "json") {
    if (raw.call_at !== undefined) body.call_at = raw.call_at;
  } else if (raw.call_at_et !== undefined) {
    const m = ET_LOCAL.exec(String(raw.call_at_et).trim());
    const ms = m && Number(m[2]) < 24 && Number(m[3]) < 60 ? etToUtc(m[1], Number(m[2]), Number(m[3])) : NaN;
    body.call_at = Number.isFinite(ms) ? new Date(ms).toISOString() : String(raw.call_at_et);
  }
  return body;
}

// The body cap, the same 8 KiB as POST /v1/earnings/action (earnings-actions.js ACTION_BODY_MAX; a test holds them
// equal, as this file does not import that module). A declared Content-Length over it is refused before any read; an
// undeclared body is read in chunks and dropped once past it. -> { raw } | { tooLarge: true } | {} (unreadable).
export const EARN_BODY_MAX = 8 * 1024;
async function readEarningsBody(request, kind, max = EARN_BODY_MAX) {
  const declared = request.headers.get("content-length");
  if (declared != null && /^\d+$/.test(declared.trim()) && Number(declared) > max) return { tooLarge: true };
  try {
    const chunks = [];
    let n = 0;
    if (request.body) {
      const reader = request.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.byteLength;
        if (n > max) {
          try { await reader.cancel(); } catch { /* closed */ }
          return { tooLarge: true };
        }
        chunks.push(value);
      }
    }
    const buf = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) { buf.set(c, o); o += c.byteLength; }
    const text = new TextDecoder().decode(buf);
    const pairs = kind === "form" ? new URLSearchParams(text) : null;
    const raw = pairs ? Object.fromEntries(pairs) : JSON.parse(text);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? { raw, pairs } : {};
  } catch {
    return {};
  }
}

async function earningsPost(request, url, auth, deps) {
  const { draw } = deps;
  if (!sameOrigin(request, url)) return forbiddenJson();
  const type = contentType(request);
  if (!type) return unsupported();
  const { raw: read, tooLarge } = await readEarningsBody(request, type);
  if (tooLarge) {
    return type === "form" ? messagePage("Not saved", "Not saved: body over 8 KB.", 413, { link: [pathOf("earnings"), "Back"], draw })
      : jsonP({ error: "body over 8 KB" }, 413);
  }
  if (!read) return type === "form" ? messagePage("Not saved", "Not saved: unreadable form.", 400, { draw }) : jsonP({ error: "body must be JSON" }, 400);
  const handler = deps.earnings && typeof deps.earnings.action === "function" ? deps.earnings.action : null;
  if (!handler) return jsonP({ error: "earnings unavailable" }, 500);
  const body = earningsBody(read, type);
  // Back to the event page, built from the integer only.
  const back = Number.isSafeInteger(body.event_id) && body.event_id > 0 ? `/p/earnings?e=${body.event_id}` : pathOf("earnings");
  let res;
  try {
    res = await handler(body, await whoForPortal(auth, request));
  } catch {
    console.error("portal view failed", "earnings-action");
    return type === "form" ? errorPage(undefined, draw) : jsonP({ error: "not saved" }, 500);
  }
  if (type === "json") return withPortalHeaders(res);
  if (res.status >= 200 && res.status < 300) return redirect(back, 303);
  let err = `HTTP ${res.status}`;
  try { err = (await res.json()).error || err; } catch { /* keep */ }
  return messagePage("Not saved", `Not saved: ${err}`, res.status, { link: [back, "Back"], draw });
}

// --- Ask (switch ASK; the router answers an unknown path while it is off) ---------------------------------------
// Two routes: a form sent (ask-send.js askForm, as deps.ask.submit) and a change of a request (ask-change.js askChange, as
// deps.ask.change). They alone take multipart/form-data, for a PDF, and a body of ASK_BODY_MAX. A multipart body is read whole at
// once, so one that is larger, or does not state its size, is refused before anything is read; the file's own limit is checked
// after, so that refusal can draw the form again with everything typed in it. Only the keys below are passed on.
export const ASK_BODY_MAX = 25 * 1024 * 1024;
const ASK_KEYS = {
  submit: ["kind", "send_id", "message", "input", "link", "pdf", "request_id", "ticker", "entity", "title", "why", "want_score", "grade_why", "keep_finding"],
  change: ["request_id", "do", "title", "text", "pdf", "link", "ticker", "why", "want_score", "grade_why", "word", "place"],
};
const ASK_LISTS = new Set(["word"]); // a name that may stand more than once: always a list
const isMultipart = (request) => /^multipart\/form-data\b/i.test(request.headers.get("content-type") || "");
async function readAsk(request, type) {
  if (type !== "multipart") return readEarningsBody(request, type, ASK_BODY_MAX);
  const declared = (request.headers.get("content-length") || "").trim();
  if (!/^\d+$/.test(declared) || Number(declared) > ASK_BODY_MAX) return { tooLarge: true };
  try { const pairs = await request.formData(); return { raw: Object.fromEntries(pairs), pairs }; } catch { return {}; }
}
async function askPost(what, request, env, url, auth, deps, now) {
  const { draw } = deps;
  if (!sameOrigin(request, url)) return forbiddenJson();
  const type = isMultipart(request) ? "multipart" : contentType(request);
  if (!type) return unsupported();
  let { raw, pairs, tooLarge } = await readAsk(request, type);
  if (tooLarge || !raw) {
    const [why, status] = tooLarge ? ["body over 25 MB", 413] : [type === "json" ? "body must be JSON" : "unreadable form", 400];
    return type === "json" ? jsonP({ error: why }, status) : messagePage("Not sent", tooLarge ? "Not sent: this is over 25 MB. A PDF can be up to 10 MB. Paste the text or the link instead." : `Not sent: ${why}.`, status, { link: [pathOf("ask"), "Back"], draw });
  }
  if (typeof deps.ask?.[what] !== "function") return jsonP({ error: "ask unavailable" }, 500);
  const body = Object.fromEntries(ASK_KEYS[what].filter((k) => raw[k] !== undefined).map((k) => [k, ASK_LISTS.has(k) ? (pairs ? pairs.getAll(k) : [raw[k]].flat()) : raw[k]]));
  // An empty file box is no file. The handler takes the file out of body, so nothing here keeps the form in memory.
  if (!(typeof body.pdf === "object" && body.pdf?.size > 0 && type === "multipart")) delete body.pdf;
  const file = Boolean(body.pdf);
  raw = pairs = null;
  let res, out;
  try {
    res = await deps.ask[what](body, await whoForPortal(auth, request));
    if (type === "json") return withPortalHeaders(res);
    out = await res.json();
  } catch {
    console.error("portal view failed", `ask-${what}`);
    return type === "json" ? jsonP({ error: "not sent" }, 500) : errorPage(undefined, draw);
  }
  // A message just sent with several articles opens at its start (portal-ask.js here), a changed article at itself.
  if (res.status >= 200 && res.status < 300) return redirect(`${pathOf("ask")}?r=${out.request.id}${out.requests && lookOn(env) ? "&all=1" : ""}`, 303);
  // Refused: the same form again, with everything typed. A page cannot put a chosen file back.
  const said = String(out.error || `HTTP ${res.status}`).replace(/^./, (c) => c.toUpperCase()).replace(/([^.?!])$/, "$1.");
  const id = what === "change" && /^\d{1,15}$/.test(String(body.request_id ?? "")) ? String(body.request_id) : null;
  return renderView("ask", request, env, url, auth, deps, now, { body, request: id, status: res.status, pdf: file, error: file && res.status !== 413 ? `${said} Attach the PDF again.` : said });
}

// --- Views --------------------------------------------------------------------------
// That grading has stopped, while it has (deps.silent, GRADER_SILENT on), else null; and the template with that line, else the
// template itself.
const silentOf = async (deps, now) => (typeof deps.silent === "function" ? await deps.silent(now) : null);
const noted = (deps, silent) => (silent ? withNotices(deps.draw, { silent }) : deps.draw);

// form: a refused Ask form, drawn again (askPost).
async function renderView(name, request, env, url, auth, deps, now, form = null) {
  const { draw } = deps;
  const view = VIEWS[name];
  const nonce = newNonce();
  const removeHere = deps.removeOn === true && REMOVE_VIEWS.has(name);
  let res;
  try {
    const silent = await silentOf(deps, now);
    const vctx = { env, url, request, auth, who: await whoForPortal(auth, request), tickers: deps.tickers || [], muted: deps.muted, wide: deps.wide, now, nonce,
      recsOn: deps.recsOn === true, grade: deps.ownerOn === true ? ownerScale() : null, feeds: deps.feeds || null, earnings: deps.earnings || null, ask: deps.ask || null,
      ...(deps.support === true ? { support: true } : {}), ...(deps.setup ? { setup: deps.setup } : {}), ...(deps.idle ? { idle: deps.idle } : {}),
      ...(silent ? { silent } : {}), // the same read as the page's line: the words of the cards that wait
      addBriefLines, // CARD_LINES: the Brief's lines (portal-brief.js import closure is pinned)
      pushReady: typeof deps.pushReady === "function" ? deps.pushReady : null, ...(form ? { form } : {}),
      // LABEL_REMOVE: only the REMOVE_VIEWS get the control (and the page its style and script); absent elsewhere.
      ...(removeHere ? { remove: true } : {}),
      // LOOK on: the views draw their cards and lists in the newer look; absent while it is off.
      ...(lookOn(env) ? { look: true } : {}) };
    const out = await view(vctx);
    const status = out?.status || 200;
    // head and rail: the feed tabs' For You / Latest switch and their right rail (counts and Next up).
    const doc = noted(deps, silent)({ title: out?.title, active: out?.active ?? name, body: out?.body, nonce, mode: auth.mode,
      recs: deps.recsOn === true, head: out?.head || "", rail: out?.rail || "", now, earnings: earningsOn(env), copy: deps.copy || null, ...(removeHere ? { remove: true } : {}),
      // ASK on: the Ask tab, and its style on the Ask page.
      ...(askOn(env) ? { ask: true } : {}),
      // Phone alerts: the More link while push is on; the settings style and script on /p/alerts only.
      ...(pushOn(env) ? { alerts: true, ...(name === "alerts" ? { alertsPage: true } : {}) } : {}),
      // OPENING not off, in the newer look: every page notes the visit, and Coverage may open with the film.
      ...(openingOn(env) ? { opening: name === "coverage" && status === 200 ? "play" : "seen" } : {}) });
    res = htmlResponse(request.method === "HEAD" ? null : doc, nonce, status);
  } catch {
    console.error("portal view failed", name);
    return errorPage(undefined, draw);
  }
  if (res.status === 200 && deps.support !== true) {
    const p = scheduleCount(env, deps, { view: name, client: clientClass(request.headers.get("user-agent"), url), via: auth.via, now });
    if (p) await p;
  }
  return res;
}

// --- Router -------------------------------------------------------------------------
// deps: { feedback(body, who), auxFeedback(body, who), tickers, muted, wide (phase 5: the wide-net keys as an SQL
// list, records.js wideNetListSql), ctx, now?, fetchImpl?, recDecide(body, who)?, recsOn?, ownerOn?,
//         feeds? { coverage(qs), aux(qs) } (the /v1/feed and /v1/aux/feed handlers, for the Coverage and Auxiliary tabs),
//         earnings? { get(qs), action(body, who) } (the GET /v1/earnings read handler and the owner-action handler),
//         ask? { page({ id, who }), submit(body, who), change(body, who) } (the Ask tab's reads, ask.js, and its two POST
//         handlers, ask-send.js and ask-change.js),
//         pushKick()? (phone alerts: sends queued tests now, through ctx.waitUntil),
//         pushReady()? (phone alerts: whether the sending keys are complete, push.js pushReady; the settings page says so),
//         copy? (the id of the analyst's copy this Worker is; null or absent: not a copy),
//         setup? ("list" | "sources": what a copy still waits for, copy-setup.js; null or absent: nothing),
//         idle? ("list" | "grader": why a copy's grader never ran, copy-setup.js; null or absent: it did, or the main Zenith),
//         silent?(now) (that grading has stopped, or null: grader-silent.js silentNotice, only while GRADER_SILENT is on),
//         gate? (the checked principal, when the request came through the sign-in gate: portal-gate.js) }
export async function portal(request, env, url, given = {}) {
  if (url.pathname.startsWith("/s/")) return staticResponse(request, url, env);
  // The page template of the look in force, for every page of this request (the handlers read it as deps.draw).
  // It says first who only looks (support) and what a copy still waits for; with neither it is the template itself.
  const gate = given.gate && typeof given.gate === "object" ? given.gate : null;
  const support = gate?.role === SUPPORT_ROLE;
  const draw = withNotices(pageFor(env), { support, setup: given.setup, copy: given.copy || null });
  const deps = { ...given, draw, support };
  const now = typeof deps.now === "function" ? deps.now() : Date.now();
  let path = url.pathname.replace(/\/{2,}/g, "/");
  if (path.length > 2) path = path.replace(/\/+$/, "");
  // deps.gate: the principal portal-gate.js checked (a request that came through the sign-in gate). The gate owns
  // sign-in, sign-out and devices, so /p/logout and /p/pair answer as unknown paths here, and so does a sign-in sent to
  // /p/login. A bookmark of the old sign-in page, which the old address may have sent on (PORTAL_PUBLIC), opens Coverage.
  // Only a role of this workspace may write. portal-gate.js has refused already what this refuses again.
  const mode = gate ? "gate" : portalMode(env);
  const reads = request.method === "GET" || request.method === "HEAD";
  if (support && !reads) return writeRefused(request, { error: SUPPORT_REFUSED, status: 403, draw });
  if (gate && !support && !WORKSPACE_ROLES.includes(gate.role)) return forbiddenJson();
  const hits = matchRoutes(path);

  const open = hits.find((h) => h.r.open)?.r.open;
  if (gate && open === "login" && reads) return redirect(pathOf("coverage"), 302);
  if (gate && (open || hits.some((h) => h.r.pair))) return notFound(draw);
  // Only an administrator makes codes for a copy, so nobody pairs a device there, signed in or not.
  const copy = deps.copy || null;
  if (copy && hits.some((h) => h.r.pair)) return notFound(draw);
  if (open === "login") return login(request, env, url, mode, now, copy, draw);
  if (open === "logout") return logout(request, url, mode, draw);

  const auth = gate ? { ok: true, mode: "gate", via: "gate", principal: gate }
    : await portalAuth(request, env, url, { now, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) });
  if (!auth.ok) {
    if (!reads || hits.some((h) => h.r.push)) return forbiddenJson();
    if (auth.mode === "session") return redirect(LOGIN(), 303);
    return messagePage("Not signed in", auth.mode === "access" ? "This portal needs an Access sign-in." : "The portal is off.", 403, { draw });
  }

  if (!hits.length) return notFound(draw);
  // EARNINGS off: the earnings paths answer as an unknown path, for every method, with no statement.
  if (hits.some((h) => h.r.earnings) && !earningsOn(env)) return notFound(draw);
  // ASK not on: the Ask paths answer as an unknown path, for every method, with no statement.
  if (hits.some((h) => h.r.ask) && !askOn(env)) return notFound(draw);
  // Push off: /p/alerts answers as an unknown path, for every method, with no statement.
  if (hits.some((h) => h.r.alerts) && !pushOn(env)) return notFound(draw);
  // OUTAGE_LIST off: /p/outages answers as an unknown path, with no statement.
  if (hits.some((h) => h.r.outages) && !outageListOn(env)) return notFound(draw);
  const method = request.method === "HEAD" ? "GET" : request.method;
  const hit = hits.find((h) => h.r.method === method);
  if (!hit) {
    const allow = [...new Set(hits.flatMap((h) => (h.r.method === "GET" ? ["GET", "HEAD"] : [h.r.method])))].join(", ");
    return notAllowed(allow, draw);
  }
  const { r, param } = hit;

  // Home-screen shortcuts saved while the manifest start_url was /p/today?src=home open Coverage, like new installs
  // (start_url /p/coverage?src=home): a phone keeps the start URL from install time. Only that exact launch URL.
  if (r.view === "today" && method === "GET" && url.search === "?src=home") return redirect(`${pathOf("coverage")}?src=home`, 302);
  if (r.redirect) return redirect(pathOf(r.redirect), 302);
  if (r.pair) return pair(request, env, url, auth, deps, now);
  if (r.api) return label(r.api, request, url, auth, deps);
  if (r.remove) return labelRemove(request, url, auth, deps);
  if (r.recs) return recsDecide(request, url, auth, deps);
  if (r.earnings === "action") return earningsPost(request, url, auth, deps);
  if (r.ask === "submit" || r.ask === "change") return askPost(r.ask, request, env, url, auth, deps, now);
  // Phone alerts: a queued test is sent in this request through ctx.waitUntil (deps.pushKick, index.js).
  // Support reads none of it: a service worker that got the key would register the visitor's own browser here.
  if (r.push && support) return writeRefused(request, { error: SUPPORT_REFUSED, status: 403, draw });
  if (r.push) {
    return pushRoute(r.push, request, env, url, auth, { now, kick: typeof deps.pushKick === "function" ? deps.pushKick : null,
      principal: principalFor(auth), who: () => whoForPortal(auth, request) });
  }
  if (r.logo) {
    // Support goes from one Zenith to the next at one address, so nothing of this one stays in the browser.
    const res = await logoRoute(env, url, param, (extra) => portalHeaders(null, support ? { ...extra, "cache-control": "no-store" } : extra));
    return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
  }
  if (r.view === "companies" && url.searchParams.has("t")) {
    const t = String(url.searchParams.get("t") || "").trim().toUpperCase();
    if (!TICKER_RE.test(t) || !(deps.tickers || []).includes(t)) return notFound(draw);
    return redirect(`${pathOf("company").slice(0, -":ticker".length)}${encodeURIComponent(t)}`, 302);
  }
  if (r.view === "company" && (!TICKER_RE.test(param || "") || !(deps.tickers || []).includes(param))) return notFound(draw);
  return renderView(r.view, request, env, url, auth, deps, now);
}
