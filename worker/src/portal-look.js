// The newer look of the portal (switch LOOK, look-mode.js): the page every view is put in. Same arguments, same addresses,
// same forms and the same scripts behind them as portal-shell.js page(); only how it is drawn differs. pageFor(env) is how
// the router gets the template in force. The parts:
//   portal-look-base.js   the colours (one place) and the base style every page inherits
//   portal-look-dots.js   the quiet ground behind the page
//   portal-look-cards.js  the story cards, the opened story and its grade scale
//   portal-look-top.js    Next up, Earnings, the group lines and the laptop's right rail
//   portal-look-ring.js   the ring round a logo, in the logo's own colours, and which logo a company's name finds
//   portal-opening.js     the film over Coverage when the app starts anew (setting OPENING)
//   portal-look-add.js    Add news, Phone alerts, More and the foot that signs out
// Each part has its style and its script text, so it can be built without touching this file.
import { html, raw } from "./portal-html.js";
import { page, headTags, eyebrowDate, HOME, ALERTS_LINK, EARN_LINK, ASK_LINK, PAGE_JS, REMOVE_SCRIPT, ALERTS_SCRIPT, ALERTS_GATE_SCRIPT, ASK_SCRIPT } from "./portal-shell.js";
import { lookOn } from "./look-mode.js";
import { MARK } from "./portal-icons.generated.js";
import { BASE_STYLE, LOOK_BG } from "./portal-look-base.js";
import { DOTS_JS } from "./portal-look-dots.js";
import { CARDS_STYLE, CARDS_JS } from "./portal-look-cards.js";
import { RING_STYLE, RING_JS } from "./portal-look-ring.js";
import { TOP_STYLE, EARN_LOOK_STYLE, TOP_JS } from "./portal-look-top.js";
import { openingHead, SEEN_SCRIPT } from "./portal-opening.js";
import { MORE_STYLE, MORE_JS, ADD_STYLE, ADD_JS, moreMenu, accountFoot } from "./portal-look-add.js";

export const pageFor = (env) => (lookOn(env) ? lookPage : page);

// The solid edge under the title and the switch once the page is scrolled.
const EDGE_JS = `
  // The sticky edge (portal-look.js).
  var edge = function () { D.documentElement.classList.toggle("stuck", window.pageYOffset > 8); };
  window.addEventListener("scroll", edge, { passive: true });
  edge();
`;
// Load more: the rail's numbers (sums, portal-look-cards.js, counts the cards now on the page), and the one beside the list's name once the whole list is on the page (in place of PAGE_JS.counts).
export const COUNTS_JS = `      var all = nd.querySelector(".modes [aria-current] i"), mode = D.querySelector(".modes [aria-current]");
      sums();
      if (all && mode && !mode.querySelector("i")) mode.appendChild(D.adoptNode(all));
`;
const LOOK_STYLE = BASE_STYLE + CARDS_STYLE + TOP_STYLE + RING_STYLE + MORE_STYLE;
// One function, in this order: the page's own parts first (portal-shell.js PAGE_JS), then each part of the look.
const ADD_SCRIPT = ADD_JS;
const LOOK_SCRIPT = PAGE_JS.open + PAGE_JS.grade + PAGE_JS.logos + RING_JS + PAGE_JS.nextup + PAGE_JS.tabs + PAGE_JS.pager + COUNTS_JS + PAGE_JS.pagerEnd + EDGE_JS + MORE_JS + CARDS_JS + TOP_JS + DOTS_JS + PAGE_JS.close;
// A page with no places (sign in, a message, an error) needs only the ground.
const BARE_SCRIPT = `
(function () {
  var D = document, reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  D.documentElement.classList.add("js");${DOTS_JS}})();
`;

// The Ember mark: beside the name, and nowhere else, turning (scripts/gen-portal-icons.mjs). The box is fixed and shows one of
// two pictures, never both. The page carries one, the loop's first picture (4 KB), so the mark stands in the first paint with no
// request. The other is the loop, linked, so it loads once: from when its size is known it is 40 px high, and only at that height
// does it take the still one's place (.mark, portal-look-base.js), with no script. So the loop must never say its width and
// height here. If it cannot load, the still mark stays. Whoever asked for less motion gets the still picture in the loop's
// place, and no loop is fetched. It says nothing the name does not: no alt text.
const markUrl = (m) => `/s/${m.name}?v=${m.sha8}`;
const LOGO = html`<span class="mark"><span><picture><source media="(prefers-reduced-motion: reduce)" srcset="${markUrl(MARK.still)}"><img src="${markUrl(MARK.turn)}" alt="" decoding="async" fetchpriority="low"></picture><img src="data:${MARK.still.type};base64,${MARK.still.b64}" alt="" decoding="sync"></span></span>`;
// The bar: a rocket, a satellite, a dish and (More, portal-look-add.js) tiles. Each has one part of class ac, which takes
// --tab while its place is the current one and is grey with the rest otherwise.
const ICON = {
  coverage: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="rotate(45 12 12)"><path d="M12 -.6C14.7 1.9 16 4.9 16 8.2C16 10.6 15.6 12.8 14.9 14.8H9.1C8.4 12.8 8 10.6 8 8.2C8 4.9 9.3 1.9 12 -.6Z"/><circle cx="12" cy="7.8" r="1.75" fill="currentColor" stroke="none"/><path fill="currentColor" d="M8.1 10.6L5 13.4V17.3L9.1 14.8ZM15.9 10.6L19 13.4V17.3L14.9 14.8Z"/><path class="ac" fill="currentColor" stroke-width="1.2" d="M10.4 18.6H13.6C13.5 20.2 12.9 21.6 12 22.8C11.1 21.6 10.5 20.2 10.4 18.6Z"/></g></svg>`,
  aux: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="rotate(45 11 11)"><rect x="8.4" y="7.4" width="5.2" height="7.2" rx="1"/><path d="M8.4 11H6.2M13.6 11h2.2"/><rect x="1.2" y="8.7" width="5" height="4.6" rx=".6" fill="currentColor"/><rect x="15.8" y="8.7" width="5" height="4.6" rx=".6" fill="currentColor"/></g><path class="ac" d="M3 15.4A5.6 5.6 0 0 0 8.6 21"/></svg>`,
  ask: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A8.6 8.6 0 0 0 15.5 17zM9.75 11.25l2.2-2.2M7.1 16.6V21M3.9 21h6.4"/><path class="ac" d="M17.6 2.9v7M14.1 6.4h7"/></svg>`,
  search: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`,
};
const SEARCH = ["search", "Search", "/p/search"];
const PLACES = [["coverage", "Coverage", "/p/coverage"], ["aux", "Auxiliary", "/p/aux"]];

// lookPage(...) -> the full HTML document. The arguments are portal-shell.js page()'s, and mean the same. More holds Search,
// Earnings (EARNINGS not off) and Phone alerts (push on) and nothing else; the other pages keep their addresses. Without the
// Add news tab (ASK off) the bar has three places. opening (OPENING on, portal-opening.js): "seen" on a signed-in page, "play" on
// Coverage, which may show the film.
export function lookPage({ title, active = "", body, nonce, mode = "", bare = false, head = "", rail = "", now = Date.now(), earnings = false, remove = false,
  alerts = false, alertsPage = false, ask = false, copy = null, opening = "" }) {
  const places = ask === true ? [...PLACES, ASK_LINK] : PLACES;
  const more = [SEARCH, ...(earnings === true ? [EARN_LINK] : []), ...(alerts === true ? [ALERTS_LINK] : [])];
  const add = !bare && (alertsPage === true || (ask === true && active === "ask"));
  const name = html`${LOGO}<b>Zenith</b>${bare ? "" : html`<span class="eyebrow">${eyebrowDate(now)}</span>`}`;
  // While phone alerts are off no page is the home of the foot, so every page carries it.
  const foot = !bare && (alerts !== true || alertsPage === true) ? accountFoot({ mode, copy }) : "";
  return `<!doctype html>${html`<html lang="en"><head>${headTags(title, LOOK_BG)}${opening === "play" && !bare ? openingHead(nonce) : ""}
<style nonce="${nonce}">${raw(LOOK_STYLE)}${earnings === true ? raw(EARN_LOOK_STYLE) : ""}${add ? raw(ADD_STYLE) : ""}</style></head>
<body${bare ? html` class="bare"` : ""}${remove === true && !bare ? html` data-rm-at="${new Date(now).toISOString()}"` : ""}><canvas class="dots" aria-hidden="true"></canvas>
<div class="app"><div class="mhead">${bare ? html`<span class="brand">${name}</span>` : html`<a class="brand" href="${HOME}">${name}</a><a class="find" href="/p/search" aria-label="Search">${ICON.search}</a>`}</div>
<main${rail ? html` class="has-rail"` : ""}><div class="col">
<header class="phead${head ? "" : " plain"}"><h1>${title || ""}</h1>${head || ""}</header>
${body}
${foot}</div>${rail ? html`<aside class="rail" aria-label="Summary">${rail}</aside>` : ""}</main></div>
${bare ? "" : html`<nav class="tabs" aria-label="Sections">${places.map(([key, label, href]) =>
    html`<a href="${href}"${key === active ? html` aria-current="page"` : ""}>${ICON[key]}${label}</a>`)}${moreMenu({ links: more, active })}</nav>
<div class="toast" role="status" aria-live="polite"><span class="msg"></span></div>`}
<script nonce="${nonce}">${opening && !bare ? raw(SEEN_SCRIPT) : ""}${bare ? raw(BARE_SCRIPT) : raw(LOOK_SCRIPT)}${remove === true && !bare ? raw(REMOVE_SCRIPT) : ""}${alertsPage === true && !bare ? (mode === "gate" ? raw(ALERTS_GATE_SCRIPT) : raw(ALERTS_SCRIPT)) : ""}${
    ask === true && active === "ask" && !bare ? raw(ASK_SCRIPT) : ""}${add ? raw(ADD_SCRIPT) : ""}</script></body></html>`}`;
}
