// The opening (setting OPENING, look-mode.js; the newer look only): a film of 1.08 seconds over Coverage, for an app that was
// closed and starts anew: the page appears through the middle of a black hole. The film is its own file (portal-opening-film.js);
// here is when it plays and what keeps it from ever standing between the reader and the page.
//   When      every start from the app's icon: Coverage at the manifest's start address (src=home), come to from no page of
//             Zenith's (by the referrer: a form sent from that page comes back to the same address). How long Zenith was
//             closed does not matter, nor does what a phone may have kept of the last visit. In a browser tab, which has no such
//             start: the first page of a visit (sessionStorage), and Zenith not on screen for AWAY_MS (localStorage).
//             Never on a reload, on back or forward, in a hidden page, with reduced motion, or where one of the two stores is
//             blocked. A visit that began on another page has no opening later.
//   Head      openingHead(nonce), in the head of Coverage alone: reads the two marks before the page writes them. Only when the
//             film will play it puts a black cover over the page, before the first paint, and asks for the film. The cover goes
//             at once when the film has not begun within START_MS, when anything fails and when the page is hidden, and after
//             WHOLE_MS in any case. A tap, a click, the wheel or a key fades it out in FADE_MS and does nothing else.
//   Marks     SEEN_SCRIPT, in every signed-in page: this visit has begun, and when Zenith was last on screen. The time is noted
//             again every NOTE_MS while the page is on screen, for a second window and for a page that ends without a word.
import { html, raw } from "./portal-html.js";
import { FILM_URL } from "./portal-opening-film.js";

export const AWAY_MS = 60 * 60_000; // an hour
export const START_MS = 1200;
export const WHOLE_MS = 2500; // the film lasts longer than its 1.08 seconds only on a device that cannot keep up
export const NOTE_MS = 60_000;
export const FADE_MS = 160;

// The decision alone, kept as source text (as TAB_STATE_JS, portal-shell.js): the tests run the text the page runs.
//   launch a start from the app's icon: the rest of this list still holds, but not visit and seen
//   visit  the visit's mark, null on its first page        seen  the stored time, null when there is none
//   type   the navigation's type                           calm  reduced motion is asked for
// A time in the future (the clock was changed), or one that is no number, counts as long ago.
export const DUE_JS = `function (v) {
    var gone = v.now - (v.seen === null ? NaN : Number(v.seen));
    return v.type !== "reload" && v.type !== "back_forward" && !v.hidden && !v.calm && (v.launch || (v.visit === null && !(gone >= 0 && gone < ${AWAY_MS})));
  }`;

export const OPENING_SCRIPT = `
(function () {
  var W = window, D = document, me = D.currentScript, due = ${DUE_JS};
  try {
    var s = W.sessionStorage, l = W.localStorage, nav = performance.getEntriesByType("navigation")[0];
    if (!due({ launch: D.referrer.indexOf(W.location.origin + "/") !== 0 && new URLSearchParams(W.location.search).get("src") === "home",
      visit: s.getItem("zt:visit"), seen: l.getItem("zt:seen"), now: Date.now(), type: nav ? nav.type : "", hidden: D.hidden,
      calm: W.matchMedia("(prefers-reduced-motion: reduce)").matches })) return;
    [s, l].forEach(function (x) { x.setItem("zt:t", "1"); x.removeItem("zt:t"); });
  } catch (_) { return; }
  var cover = D.createElement("div"), code = D.createElement("script"), clock = function () { return performance.now(); };
  var from = clock(), timer = 0, leaving = false, over = false;
  var end = function () {
    if (over) return;
    over = true;
    clearTimeout(timer);
    cover.remove(); code.remove();
    W.removeEventListener("keydown", leave, true); W.removeEventListener("pagehide", end); D.removeEventListener("visibilitychange", hide);
    try { if (O.stop) O.stop(); } catch (_) {}
    delete W.zenithOpening;
  };
  var hide = function () { if (D.hidden) end(); };
  var leave = function (e) {
    // The browser's own shortcuts still work. Anything else ends here and does not reach the page.
    if (!(e.type === "keydown" && (e.ctrlKey || e.metaKey || e.altKey))) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); }
    if (leaving) return;
    leaving = true;
    cover.style.transition = "opacity ${FADE_MS}ms linear"; cover.style.opacity = "0";
    clearTimeout(timer); timer = setTimeout(end, ${FADE_MS});
  };
  // What the film works with. late(): asked before every step of its work, and ends the opening when the time to begin is past,
  // for a page too busy for the timer. begin(): may it still begin?
  var O = W.zenithOpening = { cover: cover, stop: null, end: end,
    late: function () {
      if (clock() - from > ${START_MS}) end();
      return over || leaving;
    },
    begin: function () {
      if (O.late()) return false;
      clearTimeout(timer); timer = setTimeout(end, ${WHOLE_MS});
      return true;
    } };
  cover.id = "opening";
  cover.setAttribute("aria-hidden", "true");
  cover.style.cssText = "position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;background:#000;touch-action:none";
  ["pointerdown", "touchstart", "mousedown", "click", "wheel"].forEach(function (t) { cover.addEventListener(t, leave, { passive: false }); });
  W.addEventListener("keydown", leave, true); W.addEventListener("pagehide", end); D.addEventListener("visibilitychange", hide);
  timer = setTimeout(end, ${START_MS});
  D.documentElement.appendChild(cover);
  code.nonce = me.nonce; code.onerror = end; code.src = "${FILM_URL}";
  D.head.appendChild(code);
})();
`;
export const openingHead = (nonce) => html`<script nonce="${nonce}">${raw(OPENING_SCRIPT)}</script>`;

export const SEEN_SCRIPT = `
(function () {
  // This visit has begun, and Zenith is on screen (portal-opening.js).
  var D = document, seen = function () { try { localStorage.setItem("zt:seen", String(Date.now())); } catch (_) {} };
  var here = function () { if (!D.hidden) seen(); };
  try { sessionStorage.setItem("zt:visit", "1"); } catch (_) {}
  here();
  D.addEventListener("visibilitychange", seen);
  window.addEventListener("pagehide", here);
  setInterval(here, ${NOTE_MS});
})();
`;
