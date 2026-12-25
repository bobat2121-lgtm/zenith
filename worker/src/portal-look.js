// The newer look of the portal (switch LOOK, look-mode.js): the page every view is put in. Same arguments, same addresses,
// same forms and the same scripts behind them as portal-shell.js page(); only how it is drawn differs. pageFor(env) is how
// the router gets the template in force. The parts:
//   portal-look-base.js   the colours (one place) and the base style every page inherits
//   portal-look-dots.js   the quiet ground behind the page
//   portal-look-cards.js  the story cards, the opened story and its grade scale
//   portal-look-top.js    Next up, Earnings, the group lines and the laptop's right rail
//   portal-look-ring.js   the ring round a logo, in the logo's own colours, and which logo a company's name finds
//   portal-look-add.js    Add news, Phone alerts, More and the foot that signs out
// Each part has its style and its script text, so it can be built without touching this file.
import { html, raw } from "./portal-html.js";
import { page, headTags, eyebrowDate, HOME, ALERTS_LINK, EARN_LINK, ASK_LINK, PAGE_JS, REMOVE_SCRIPT, ALERTS_SCRIPT, ASK_SCRIPT } from "./portal-shell.js";
import { lookOn } from "./look-mode.js";
import { MARK } from "./portal-icons.generated.js";
import { BASE_STYLE, LOOK_BG } from "./portal-look-base.js";
import { DOTS_JS } from "./portal-look-dots.js";
import { CARDS_STYLE, CARDS_JS } from "./portal-look-cards.js";
import { RING_STYLE, RING_JS } from "./portal-look-ring.js";
import { TOP_STYLE, EARN_LOOK_STYLE, TOP_JS } from "./portal-look-top.js";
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
const ICON = {
  coverage: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="3.5" width="15" height="17" rx="2.5"/><path d="M8 8h8M8 12h8M8 16h4.5"/></svg>`,
  aux: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 20.5 8 12 12.5 3.5 8z"/><path d="M3.5 12.2 12 16.7l8.5-4.5M3.5 16.4 12 20.9l8.5-4.5"/></svg>`,
  ask: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11.5h-8L8 20v-3.500H4z"/><path d="M12 8v5.500M9.250 10.750h5.500"/></svg>`,
  search: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`,
};
const SEARCH = ["search", "Search", "/p/search"];
const PLACES = [["coverage", "Coverage", "/p/coverage"], ["aux", "Auxiliary", "/p/aux"]];

// lookPage(...) -> the full HTML document. The arguments are portal-shell.js page()'s, and mean the same. More holds Search,
// Earnings (EARNINGS not off) and Phone alerts (push on) and nothing else; the other pages keep their addresses. Without the
// Add news tab (ASK off) the bar has three places.
export function lookPage({ title, active = "", body, nonce, mode = "", bare = false, head = "", rail = "", now = Date.now(), earnings = false, remove = false,
  alerts = false, alertsPage = false, ask = false, copy = null }) {
  const places = ask === true ? [...PLACES, ASK_LINK] : PLACES;
  const more = [SEARCH, ...(earnings === true ? [EARN_LINK] : []), ...(alerts === true ? [ALERTS_LINK] : [])];
  const add = !bare && (alertsPage === true || (ask === true && active === "ask"));
  const name = html`${LOGO}<b>Zenith</b>${bare ? "" : html`<span class="eyebrow">${eyebrowDate(now)}</span>`}`;
  // While phone alerts are off no page is the home of the foot, so every page carries it.
  const foot = !bare && (alerts !== true || alertsPage === true) ? accountFoot({ mode, copy }) : "";
  return `<!doctype html>${html`<html lang="en"><head>${headTags(title, LOOK_BG)}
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
<script nonce="${nonce}">${bare ? raw(BARE_SCRIPT) : raw(LOOK_SCRIPT)}${remove === true && !bare ? raw(REMOVE_SCRIPT) : ""}${alertsPage === true && !bare ? raw(ALERTS_SCRIPT) : ""}${
    ask === true && active === "ask" && !bare ? raw(ASK_SCRIPT) : ""}${add ? raw(ADD_SCRIPT) : ""}</script></body></html>`}`;
}
