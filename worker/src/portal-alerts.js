// Portal: Phone alerts, /p/alerts (web push settings for this device). One VIEWS line and one ROUTES line in portal.js;
// the More link is added by page() only while push is on (portal-shell.js ALERTS_LINK).
//   push off -> /p/alerts is 404 (portal.js answers before this view runs), with no statement.
//   push on  -> turn alerts on or off for this device, send a test, and choose, per device, among the four categories
//               (Coverage For You, Coverage Latest, Auxiliary For You, Auxiliary Latest) and whether For You titles show
//               the score. Each choice shows a live estimate from the last 7 days ("about n a day").
// The page holds no device data: the shell's settings script (portal-shell.js ALERTS_SCRIPT, only on this page) reads
// this device's subscription in the browser and asks POST /p/api/push/state for its choices; each toggle posts
// /p/api/push/prefs. Without JavaScript the page says so. Every string goes through `html` interpolation.
// Estimates: one read of each tab's own list (portal-feed.js feedQuery, the same lists the alerts follow, at most
// MAX_LIMIT cards each) through vctx.feeds; a failed read says "estimate unavailable", nothing else changes.
// OUTAGE_LIST not off: under the choices, the news sources that are out now (portal-outages.js).
// RECS on: one quiet link to Recommendations at the foot, its only link in the newer look (More does not hold it there).
// Imports no sender: push.js and webpush.js are imported only by index.js.
import { html, raw } from "./portal-html.js";
import { feedQuery, MAX_LIMIT } from "./portal-feed.js";
import { CATEGORIES, SHOW_SCORE, OPS_ALARM, opsOn, prefKeysOf, pushDefaultsOf } from "./push-routes.js";
import { PUSH_MAX_LAG_HOURS } from "./push-rules.js";
import { outagesPart } from "./portal-outages.js";

export const ALERTS_PATH = "/p/alerts";
export const ESTIMATE_DAYS = 7;
const DAY = 86_400_000;
const HOUR = 3_600_000;

export const MEANING = Object.freeze({
  coverage_foryou: "A covered company's item enters For You (graded 60 or more).",
  coverage_latest: "Every new card on Coverage Latest, before it is graded.",
  aux_foryou: "An auxiliary name's item enters For You (graded 60 or more).",
  aux_latest: "Every new card on Auxiliary Latest, before it is graded. The busiest choice.",
});
const GROUPS = Object.freeze([["coverage", "Coverage"], ["aux", "Auxiliary"]]);

// recentCount(items, now) -> { n, capped, span }: cards first seen in the last ESTIMATE_DAYS days that would pass the
// alerts' lag rule (first seen within PUSH_MAX_LAG_HOURS of a published date, when there is one). capped: the list was full
// and its oldest card is still inside the window, so the list covers only span ms (now - its oldest card): the rate is
// then taken over that span instead of the whole window (a busy list such as Auxiliary Latest fills one read in a day or
// two).
export function recentCount(items, now) {
  const list = Array.isArray(items) ? items : [];
  const from = now - ESTIMATE_DAYS * DAY;
  let n = 0;
  let oldest = Infinity;
  for (const it of list) {
    const seen = Date.parse(it?.first_seen || "");
    if (!Number.isFinite(seen)) continue;
    oldest = Math.min(oldest, seen);
    if (seen < from || seen > now + HOUR) continue;
    const pub = Date.parse(it?.published || "");
    if (Number.isFinite(pub) && seen - pub > PUSH_MAX_LAG_HOURS * HOUR) continue;
    n++;
  }
  const capped = list.length >= MAX_LIMIT && oldest >= from;
  return { n, capped, span: capped ? Math.max(0, now - oldest) : ESTIMATE_DAYS * DAY };
}

// estimateText({ n, capped } | null) -> the line under a choice.
export function estimateText(e) {
  if (!e || !Number.isSafeInteger(e.n) || e.n < 0) return "Estimate unavailable";
  const perDay = Math.round(e.n / ESTIMATE_DAYS);
  if (e.capped) {
    // The rate over the span the full list covers (at least an hour, so a burst does not read as a day's rate).
    const span = Math.max(HOUR, Number.isFinite(e.span) ? e.span : ESTIMATE_DAYS * DAY);
    const rate = Math.max(1, Math.round((e.n * DAY) / span));
    const [k, unit] = span >= DAY ? [Math.round(span / DAY), "day"] : [Math.round(span / HOUR), "hour"];
    return `About ${rate} a day (from the last ${k === 1 ? unit : `${k} ${unit}s`})`;
  }
  if (e.n === 0) return `None in the last ${ESTIMATE_DAYS} days`;
  if (e.n < ESTIMATE_DAYS) return `About ${e.n} a week (last ${ESTIMATE_DAYS} days)`;
  return `About ${perDay} a day (last ${ESTIMATE_DAYS} days)`;
}

async function estimate(feeds, cat, now) {
  const f = feeds?.[cat.pipeline];
  if (typeof f !== "function") return null;
  try {
    const res = await f(feedQuery({ mode: cat.mode, limit: MAX_LIMIT }));
    if (!res || !res.ok || typeof res.json !== "function") return null;
    const j = await res.json();
    return j && Array.isArray(j.items) ? recentCount(j.items, now) : null;
  } catch {
    return null;
  }
}

// Operations: the choice exists only while OPS_TOKEN is set (push-routes.js opsOn). On a private copy of Zenith the only
// alarm is that its own grading stopped (ops-alert.js).
export const OPS_MEANING = Object.freeze({
  main: "Zenith itself needs a look: grading has stopped, a source is late, or a part does not answer.",
  copy: "News is waiting and nothing has been graded for over an hour.",
});
const toggle = (defaults, key, title, meaning, est) => html`<li><label class="al-row"><input type="checkbox" data-pref="${key}"${
  defaults[key] === 1 ? html` checked` : ""} disabled><span class="al-txt"><b>${title}</b><span class="meta">${meaning}</span>${
  est === null ? "" : html`<span class="meta al-est">${est}</span>`}</span></label></li>`;

const RECS_STYLE = ".al-recs{margin:0}.al-recs a{display:inline-flex;align-items:center;min-height:44px;font-size:13.5px;color:var(--text2)}";

// alertsView(vctx) -> { title, active, body }. vctx.pushReady (index.js) says whether the sending keys are complete.
export async function alertsView(vctx) {
  if (vctx?.auth?.ok !== true) return { title: "Phone alerts", active: "alerts", status: 403, body: html`<p>Not signed in.</p>` };
  // A support visit: a device belongs to the analyst, and "Turn off" would end the visitor's own alerts in this browser.
  if (vctx.support === true) {
    return { title: "Phone alerts", active: "alerts", body: html`<p>Alerts are turned on, turned off and chosen on the analyst’s own phone or browser. This visit cannot change them.</p>` };
  }
  const { env, now, feeds } = vctx;
  const est = await Promise.all(CATEGORIES.map((c) => estimate(feeds, c, now)));
  const outages = await outagesPart(env, now);
  let ready = true;
  try { ready = typeof vctx.pushReady === "function" ? (await vctx.pushReady()) !== false : true; } catch { ready = false; }
  const on = pushDefaultsOf(env);
  const defaults = JSON.stringify(Object.fromEntries(prefKeysOf(env).map((k) => [k, on[k] === 1])));
  const groups = GROUPS.map(([p, name]) => html`<h2>${name}</h2><ul class="al-list">${CATEGORIES.map((c, i) => (c.pipeline !== p ? ""
    : toggle(on, c.key, c.mode === "foryou" ? "For You" : "Latest", MEANING[c.key], estimateText(est[i]))))}</ul>`);
  const body = html`<section class="alerts" data-push-settings data-key="${env.VAPID_PUBLIC_KEY}" data-defaults="${defaults}">
<p class="meta">Choose what this device gets. Each phone or browser keeps its own choices.</p>
${ready ? "" : html`<p class="meta al-warn">Alerts cannot be sent yet: the sending keys are not complete.</p>`}
<p class="status al-status" role="status">This page needs JavaScript to turn alerts on.</p>
<p class="meta al-home" hidden>On iPhone: add Zenith to your Home Screen (Share, then Add to Home Screen), open it from there, then turn alerts on. Needs iOS 16.4 or later.</p>
<div class="btns"><button type="button" data-push="on">Turn on for this device</button><button type="button" data-push="test">Send a test to my devices</button><button type="button" data-push="off">Turn off</button></div>
${groups}${opsOn(env) ? html`
<h2>Operations</h2><ul class="al-list">${toggle(on, OPS_ALARM, "Operations", OPS_MEANING[env.COPY_ID ? "copy" : "main"], null)}</ul>` : ""}
<h2>Lock screen</h2><ul class="al-list">${toggle(on, SHOW_SCORE, "Show the score", "For You alerts show the score next to the band word. Turn it off to show the band word only, since anyone near the phone can read the lock screen.", null)}</ul>
<p class="meta al-note">One alert per story: a copy of a story already alerted never alerts again, and an item that moves from Latest to For You alerts once more only if both are on. Items first seen more than 3 days ago, or found more than 3 days after they were published, never alert.</p>${
    vctx.recsOn === true ? html`
<style nonce="${vctx.nonce}">${raw(RECS_STYLE)}</style><p class="al-recs"><a href="/p/recs">Recommendations</a></p>` : ""}
</section>${outages ? html`
<section>${outages}</section>` : ""}`;
  return { title: "Phone alerts", active: "alerts", body };
}
