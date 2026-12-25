// The newer look above and beside the list of Coverage and Auxiliary (switch LOOK): Next up, Earnings, the lines that open a
// group ("Leads", "Newest first", a day) and the laptop's right rail. The base style is portal-look-base.js; the colours are
// its variables; the earnings cards are portal-look-earnings.js. portal-feed.js calls the functions below while the look is on:
//   nextUpParts(nu, { now }) -> { strip, sheet }: the phone's row of dates and the full list, as portal-nextup.js nextUpStrip.
//   topBlock({ kind, nu, now, strip, band }) -> what stands under the switch, before the list. nu is portal-nextup.js
//     loadNextUp's answer or null, strip nextUpParts' answer or null, band portal-earnings.js earningsBand's markup.
//   groupHead(key) -> the line over a group. key: lead | rest (For You), today | yesterday | earlier (Latest).
//   railBlock({ kind, items, nu, now }) -> the right rail. items: the For You cards, or null (Latest, or a failed read).
// A date is a card with its day in a box, always open: a row to swipe on the phone, one above the other in the rail. A tap on
// a card, or See all, opens the full list at that date; the list needs no script (its address is #nu-sheet), and its rows
// open what they always did.
import { html, zoneFor } from "./portal-html.js";
import { RAIL_ROWS, EMPTY, TONE, countdown, dayN, dayParts, dayHead, dateBox, evPic, hot, notes } from "./portal-nextup.js";
import { rowHead, IC_RIGHT } from "./portal-look-earnings.js";
import { logoTries } from "./portal-look-ring.js";
export { EARN_LOOK_STYLE } from "./portal-look-earnings.js";

export function topBlock({ strip, band }) {
  return html`${strip ? strip.strip : ""}${band}`;
}

// Due today: a certain date of today. An estimated one is not called due.
const dueNow = (e, today) => !e.approx && !e.part && dayN(today, e.date) === 0;
// A results row is named by its period ("first quarter of 2027 results"): it opens with a capital like every other title.
const titleOf = (e, whole = false) => ((whole && e.full) || e.title).replace(/^(?:first|second|third|fourth|fiscal|full|quarterly)\b/, (w) => w[0].toUpperCase() + w.slice(1));
// Gold: earnings and investor days. Blue: a day to listen in on; a deal or a change of management is news and stays plain.
const LABEL = { gold: " gold", grey: " soft", quiet: " dash" };
const TALKS = new Set(["Conference", "Event", "Meeting"]);
const kindLabel = (e) => html`<span class="ev2${TALKS.has(e.type) ? " sky" : LABEL[TONE[e.type] ?? "grey"] ?? ""}">${e.type}</span>`;
const evAv = (e) => html`<span class="nu-av"${logoTries(e.name, { ticker: e.ticker, picture: evPic(e) })}>${evPic(e)}</span>`;
const leftOf = (e, now, today) => html`<span class="nu-in${dueNow(e, today) ? " now" : ""}">${countdown(e, now, today)}</span>`;

// The phone card's width, by its words: wide enough for a title on two lines (the longest take three), and never so wide
// that the next card is out of sight (the style caps it by the screen). One of five steps, as no style can be written on it.
// The measures are the average letter's width in each text's own size.
const STEPS = [268, 287, 306, 325, 344];
export function cardStep(e, left) {
  const box = 88;
  const name = e.name.length * 8 + (e.ticker ? e.ticker.length * 9 + 7 : 0) + 41;
  const title = e.title.length * 7.3;
  const foot = e.type.length * 7.2 + left.length * 7.4 + 30;
  let w = Math.max(STEPS[0], box + name, box + foot);
  if (title > w - box) w = Math.max(w, box + title / 2 + 34);
  const i = STEPS.findIndex((s) => s >= w);
  return i < 0 ? STEPS.length - 1 : i;
}

// The day in its box; an estimated day carries a small sign before it.
function dayBox(e, today) {
  if (!e.approx || e.part) return dateBox(e, today);
  const p = dayParts(e.date);
  return html`<span class="m">${p.mo}</span><span class="d est"><i>~</i>${p.d}</span><span class="w">${p.wd}</span>`;
}

function dateCard(e, n, { now, today }) {
  return html`<a class="ec s${cardStep(e, countdown(e, now, today))}${hot(e) ? " hot" : ""}" href="#nu-sheet" data-sheet="${n}" role="listitem">
<span class="db">${dayBox(e, today)}</span><span class="ec-b"><span class="ec-who">${evAv(e)}<b>${e.name}</b>${
  e.ticker ? html`<span class="tick">${e.ticker}</span>` : ""}</span><span class="ec-t">${titleOf(e)}</span>
<span class="ec-m">${kindLabel(e)}${leftOf(e, now, today)}</span></span></a>`;
}

// The cards with their line and the way to the rest. The phone's row and the rail differ only in their style and in the last
// card's words (the script counts what the rail had no room for).
function dates(nu, { now, cls }) {
  const N = nu.events.length;
  const see = N ? html`<a class="see" href="#nu-sheet" data-sheet="-1">See all${IC_RIGHT}</a>` : "";
  // With no date the full list has no way in, so its lines stand here.
  const line = N === 0 || nu.kind === "aux" ? notes(nu) : "";
  return html`<section class="${cls}" aria-label="Next up">${rowHead("Next up · 30 days", N, see)}
${N ? html`<div class="strip" role="list">${nu.events.slice(0, RAIL_ROWS).map((e, n) => dateCard(e, n, { now, today: nu.today }))}<a class="ec more" href="#nu-sheet" data-sheet="-1" data-n="${N}"${
  N > RAIL_ROWS ? "" : html` hidden`}><span>See all ${N}</span>${IC_RIGHT}</a></div>` : html`<p class="nus-empty">${EMPTY}</p>`}${line}</section>`;
}

const IC_ARROW = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16M14 6l6 6-6 6"/></svg>`;
const IC_X = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>`;
function sheetRow(e, n, { now, today }) {
  const go = e.href ? html`<span class="nu-go">${e.href.startsWith("/p/earnings") ? "Open earnings" : "Open story"}${IC_ARROW}</span>` : "";
  const cls = `nu-row${hot(e) ? " hot" : ""}`;
  const inner = html`${evAv(e)}<span class="nu-who"><b>${e.name}</b>${e.ticker ? html`<span class="tick">${e.ticker}</span>` : ""}</span>
${leftOf(e, now, today)}<span class="nu-t">${titleOf(e, true)}</span><span class="nu-m">${kindLabel(e)}${e.time ? html`<span>${e.time}</span>` : ""}${go}</span>`;
  return e.href ? html`<a class="${cls}" href="${e.href}" role="listitem" data-n="${n}">${inner}</a>` : html`<div class="${cls}" role="listitem" data-n="${n}">${inner}</div>`;
}

export function nextUpParts(nu, { now }) {
  const N = nu.events.length, today = nu.today;
  let day = null;
  const rows = nu.events.map((e, n) => {
    const d = dayHead(e, today);
    const head = d.k === day ? "" : html`<div class="nu-day" role="presentation">${d.label}${d.sub ? html`<em>${d.sub}</em>` : ""}</div>`;
    day = d.k;
    return html`${head}${sheetRow(e, n, { now, today })}`;
  });
  const sheet = html`<div class="sheet-bd"></div><div class="sheet" id="nu-sheet" role="dialog" aria-modal="true" aria-labelledby="nu-sheet-t" tabindex="-1"><div class="grab" aria-hidden="true"></div>
<div class="sheet-hd"><h2 id="nu-sheet-t">Next up <span class="nu-ct">${N}</span></h2><span class="sub">Next 30 days, ${nu.kind === "aux" ? "Auxiliary" : "Coverage"}</span><a class="x" href="#" aria-label="Close">${IC_X}</a></div>
<div class="nu-body" role="list">${N ? rows : html`<div class="nu-empty">${EMPTY}</div>`}${notes(nu)}</div></div>`;
  return { strip: dates(nu, { now, cls: "nus" }), sheet };
}

const HEADS = { lead: ["Leads", "pinned first"], rest: ["Newest first", ""], today: ["Today", ""], yesterday: ["Yesterday", ""], earlier: ["Earlier", ""] };
export function groupHead(key) {
  const [name, note] = HEADS[key];
  return html`<div class="group${key === "lead" ? " z-lead" : ""}">${key === "lead" ? html`<span class="sw"></span>` : ""}<b>${name}</b>${note ? html` <span>${note}</span>` : ""}</div>`;
}

// The For You cards by band, each under the grade it shows (the reader's own once there is one, as portal-look-cards.js): one quiet line at the top of the rail, a band with no card left out. The line keeps its height
// on Latest too, so Next up stands level with the page title on both lists.
export function railBlock({ items, nu, now }) {
  const own = (it) => (it.owner_score === null || it.owner_score === undefined || it.owner_score === "" ? null : zoneFor(Number(it.owner_score)));
  const shown = (items || []).filter(Boolean).map((it) => (own(it) ?? it).band);
  const n = (b) => shown.filter((s) => (s === "data" ? "reject" : s) === b).length;
  const bands = [["lead", "Lead"], ["digest", "Digest"], ["borderline", "Borderline"], ["reject", "Reject"]].filter(([b]) => n(b) > 0);
  const sum = html`<div class="sum"${bands.length ? html` role="group" aria-label="In For You"` : ""}>${bands.map(([b, w]) => html`<span class="z-${b}"><b>${n(b)}</b> ${w}</span>`)}</div>`;
  return html`${sum}${nu ? dates(nu, { now, cls: "nus up" }) : ""}`;
}

export const TOP_STYLE = `
.group{display:flex;align-items:center;gap:7px;height:20px;margin:7px 6px 10px 14px;font-size:14px;color:var(--text2);white-space:nowrap}
.group b{font:660 16px/1 var(--f-head);letter-spacing:-.008em;color:var(--text)}.group::after{content:"";flex:1;height:1px;margin-left:8px;background:var(--line)}
.group .sw{width:8px;height:8px;border-radius:50%;background:var(--c-lead)}.group.z-lead::after{background:linear-gradient(90deg,var(--c-lead),var(--line) 40%)}
.col>.line-note{display:flex;flex-wrap:wrap;align-items:center;gap:0 14px;margin-top:0;margin-bottom:0;font-size:13.5px;color:var(--text2)}.line-note a.loadmore{padding:0;background:none;box-shadow:none;font-size:13.5px;font-weight:500;color:var(--text2);text-decoration:underline;text-decoration-color:var(--under)}.line-note a.loadmore:hover{box-shadow:none;color:var(--text)}.line-note span{margin-top:-9px;padding-bottom:9px}
.nus-hd,.nu-hd{display:flex;flex-wrap:wrap;align-items:center;gap:0 9px;min-height:42px;margin:0 0 0 14px;white-space:nowrap}.nus-hd h3,.panel .nu-hd h3{display:flex;align-items:baseline;gap:7px;margin:0;font:660 17px/1 var(--f-head);letter-spacing:-.01em}.nus-hd h3 span,.panel .nu-hd h3 span{font:400 14px/1 var(--f-ui);letter-spacing:0;color:var(--text2)}
.nu-ct{min-width:22px;padding:0 6px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line2);background:var(--card);text-align:center;font:600 13px/21px var(--f-ui);letter-spacing:0;color:var(--text);font-variant-numeric:tabular-nums}
.see{position:relative;z-index:0;display:inline-flex;align-items:center;gap:8px;min-height:44px;margin-left:auto;padding:0 12px;font-size:14px;font-weight:600;text-decoration:none;white-space:nowrap}.see::before{content:"";position:absolute;z-index:-1;inset:6px 0;border-radius:9px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line2)}.see:hover::before{box-shadow:inset 0 0 0 1px var(--text2)}.see svg{width:14px;height:14px;margin:0 -3px 0 -2px}
.ar{display:none}
.nus>.strip{display:flex;gap:9px;margin:0 calc(var(--gut)*-1);padding:0 var(--gut);overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scroll-padding-left:var(--gut);scrollbar-width:none;overscroll-behavior-x:contain}.strip::-webkit-scrollbar{display:none}
.ec{flex:none;scroll-snap-align:start;display:flex;gap:12px;width:268px;max-width:calc(100vw - 46px);padding:10px 13px 10px 10px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);text-decoration:none}.ec:hover{box-shadow:inset 0 0 0 1px var(--line2)}.ec:focus-visible{outline-offset:-2px;border-radius:11px}
.ec.s1{width:287px}.ec.s2{width:306px}.ec.s3{width:325px}.ec.s4{width:344px}.ec:first-child:has(+.more[hidden]){width:100%;max-width:none}
.db{flex:none;min-width:52px;display:flex;flex-direction:column;align-items:center;justify-content:center;border-radius:7px;background:var(--raised);font-size:12.5px;font-weight:500;line-height:1.2;color:var(--text2)}.db .d{font:700 25px/27px var(--f-head);letter-spacing:-.03em;color:var(--text);font-variant-numeric:tabular-nums lining-nums}.db .d.est{font-size:23px}.db .d i{margin:0 1px 0 -2px;font-size:14px;font-weight:600;font-style:normal;color:var(--text2);vertical-align:2px}.db .d.sm{font-size:15px;line-height:19px;letter-spacing:-.02em;text-align:center}.db .d.xs{font-size:12.5px;line-height:15px;margin:2px 0}.db .w.now,.nu-in.now{color:var(--ember)}
.ec.hot{background:linear-gradient(90deg,var(--gold-soft),transparent 78%),var(--card)}.ec.hot,.ec.hot:hover{box-shadow:inset 0 0 0 1px var(--gold-line)}.ec.hot .db{background:var(--gold);color:var(--on-gold-2)}.ec.hot .db :is(.d,.d i){color:var(--on-gold)}.ec.hot .db .w.now{color:var(--on-gold);font-weight:700}.hot .nu-in{color:var(--gold)}
.nu-row.hot{background:linear-gradient(90deg,var(--gold-soft),transparent 78%)}.nu-row.hot::after{content:"";position:absolute;left:0;top:0;bottom:0;width:2.5px;background:var(--gold)}
.ec-b{flex:1;min-width:0;display:flex;flex-direction:column}.ec-who,.nu-who{display:flex;align-items:center;gap:0 7px;min-width:0}.ec-who{min-height:24px}.ec-who b,.nu-who b{font-weight:600;font-size:15px;line-height:19px;color:var(--text);overflow-wrap:anywhere}.nu-who{flex-wrap:wrap}.nu-who b{font-size:15.5px;line-height:21px}
.nu-av{position:relative;flex:none;width:24px;height:24px}.nu-av .pic{position:absolute;inset:0}.nu-av .pic.mono{font-size:8.5px}.nu-av .pic.mono.long{font-size:7.5px}
.ec-t{margin:3px 0 7px;font-size:15px;line-height:20px;color:var(--body);overflow-wrap:anywhere;text-wrap:pretty}.ec-m{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto}.nu-in{font-size:13.5px;font-weight:600;color:var(--text);white-space:nowrap}
.ec.more{width:112px;flex-direction:column;align-items:center;justify-content:center;gap:9px;font-weight:600;text-align:center}.ec.more svg{width:18px;height:18px}
.ev2{display:inline-block;padding:0 7px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--line2);font-size:12.5px;line-height:21px;font-weight:600;color:var(--text);white-space:nowrap}.ev2.gold{background:var(--gold);color:var(--on-gold);box-shadow:none}.ev2.sky{color:var(--sky);background:var(--sky-soft);box-shadow:inset 0 0 0 1px var(--sky-line)}.ev2.soft,.ev2.t-grey{color:var(--text2)}.ev2.dash{box-shadow:none;border:1px dashed var(--line2);line-height:19px;padding:0 6px}
.nu-note{display:flex;gap:9px;align-items:flex-start;padding:9px 14px 0;font-size:13.5px;line-height:1.42;color:var(--text2);text-wrap:pretty}.nu-note svg{flex:none;width:15px;height:15px;margin-top:2px}.nu-empty{padding:2px 0 8px;color:var(--text2)}.nus>.nus-empty{margin:0 14px 6px;color:var(--text2)}.nus+.group{margin-top:12px}
.nu-day{padding:12px 0 5px;font:640 15px/20px var(--f-head)}.nu-day em{margin-left:6px;font:400 13.5px/1 var(--f-ui);font-style:normal;color:var(--text2)}
.nu-row{position:relative;display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:0 12px;padding:9px 0 12px;color:var(--text2);text-decoration:none}.nu-row+.nu-row::before{content:"";position:absolute;left:calc(var(--rp,0px) + 48px);right:var(--rp,0px);top:0;height:1px;background:var(--line)}.nu-row .nu-av{width:36px;height:36px;margin-top:1px;grid-row:1/span 3}.nu-row .nu-av .pic.mono{font-size:12px}.nu-row .nu-av .pic.mono.long{font-size:10.5px}
a.nu-row:hover{background:var(--hover)}a.nu-row:focus-visible{outline-offset:-2px}.nu-row .nu-in{line-height:21px}.nu-t{grid-column:2/-1;margin:2px 0 7px;font-size:15px;line-height:21px;color:var(--body);overflow-wrap:anywhere;text-wrap:pretty}.nu-m{grid-column:2/-1;display:flex;flex-wrap:wrap;align-items:center;gap:4px 9px;font-size:13.5px}
.nu-go{display:flex;align-items:center;gap:7px;margin-left:auto;color:var(--text);font-weight:600;white-space:nowrap}.nu-go svg{width:16px;height:16px}
.sheet-bd{position:fixed;inset:0;z-index:10;background:var(--scrim);opacity:0;visibility:hidden;transition:.22s}.sheet-bd.on,.sheet-bd:has(+.sheet:target){opacity:1;visibility:visible}
.sheet{position:fixed;z-index:11;left:0;right:0;bottom:0;height:calc(100% - var(--safe) - 28px);max-width:640px;margin:0 auto;display:flex;flex-direction:column;background:var(--card);border-radius:18px 18px 0 0;box-shadow:0 0 0 1px var(--line);transform:translateY(40px);opacity:0;visibility:hidden;transition:.26s var(--ease)}.sheet.on,.sheet:target{transform:none;opacity:1;visibility:visible;transition:.26s var(--ease),visibility 0s}
.sheet:focus{outline:none}.grab{position:absolute;left:50%;top:8px;width:40px;height:4px;margin-left:-20px;border-radius:2px;background:var(--line2)}
.sheet-hd{position:relative;flex:none;padding:21px 70px 11px 20px;border-bottom:1px solid var(--line);touch-action:none}.sheet-hd h2{margin:0;font:700 24px/28px var(--f-head);letter-spacing:-.02em}.sheet-hd .nu-ct{min-width:24px;line-height:22px}.sheet-hd .sub{display:block;margin:1px 0 0;font:400 13.5px/1.45 var(--f-ui);color:var(--text2)}
.sheet-hd .x{position:absolute;right:10px;top:16px;width:46px;height:46px;border-radius:50%;display:grid;place-items:center}.sheet-hd .x::before{content:"";position:absolute;inset:3px;border-radius:50%;box-shadow:inset 0 0 0 1px var(--line2)}.sheet-hd .x:hover::before{box-shadow:inset 0 0 0 1px var(--text2)}.sheet-hd .x svg{width:20px;height:20px}
.sheet .nu-body{--rp:20px;position:relative;flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 0 calc(24px + env(safe-area-inset-bottom,0px));scrollbar-width:thin;scrollbar-color:var(--line2) var(--card)}.sheet .nu-day{position:sticky;top:0;z-index:1;padding:12px 20px 5px;background:var(--card)}.sheet .nu-row{padding-left:20px;padding-right:20px}.sheet .nu-empty{padding:16px 20px 8px}.sheet .nu-note{margin-top:8px;padding:14px 20px 0;border-top:1px solid var(--line)}
.sheet .nu-row.flash{background:var(--raised);animation:nu-here .75s ease-out .18s backwards}@keyframes nu-here{0%,35%{background:var(--line2)}100%{background:var(--raised)}}
@media (max-width:374px){.nus-hd{gap:0 7px}.nus-hd h3{gap:5px}}
@media (min-width:600px){
.nus-hd .see+.ar:not([hidden]){display:flex;margin-left:-3px}.ar button{width:36px;height:44px;display:grid;place-items:center;padding:0;border:0;background:none;color:var(--text);transition:opacity .2s}.ar button:disabled{opacity:.28;cursor:default}.ar svg{width:18px;height:18px}
.strip.r,.earn-row.r{-webkit-mask:linear-gradient(90deg,currentColor calc(100% - 46px),transparent calc(100% - 3px));mask:linear-gradient(90deg,currentColor calc(100% - 46px),transparent calc(100% - 3px))}
.strip.l,.earn-row.l{-webkit-mask:linear-gradient(90deg,transparent 3px,currentColor 30px);mask:linear-gradient(90deg,transparent 3px,currentColor 30px)}
.strip.l.r,.earn-row.l.r{-webkit-mask:linear-gradient(90deg,transparent 3px,currentColor 30px calc(100% - 46px),transparent calc(100% - 3px));mask:linear-gradient(90deg,transparent 3px,currentColor 30px calc(100% - 46px),transparent calc(100% - 3px))}
}
@media (min-width:1120px){
.line-note span{margin:0;padding:0}.nus{display:none}.nus-hd{min-height:44px;margin-left:22px}.nus-hd h3{font-size:18px}.group{height:22px;margin:8px 6px 12px 22px}.group b{font-size:17px}
.sum{display:flex;flex-wrap:wrap;justify-content:center;gap:4px 16px;min-height:14px;font-size:13.5px;line-height:14px;color:var(--text2);white-space:nowrap}.sum b{margin-right:2px;font:680 16px/12px var(--f-head);color:var(--zc);font-variant-numeric:tabular-nums}
.nus.up{display:block}.up .nus-hd{min-height:42px;margin-left:2px}.nus-hd .see{margin-right:0}.up .ar{display:none!important}.up>.strip{flex-direction:column;gap:8px;margin:0;padding:0;overflow:visible}.up .ec,.up .ec:first-child:has(+.more[hidden]){width:100%;max-width:none;padding:9px 13px 9px 9px}.up .ec.more{flex-direction:row;gap:8px;height:40px;padding:0;font-size:14.5px}.up .ec.more svg{width:15px;height:15px}.up>.nus-empty{margin-left:2px}
.sheet{top:0;height:fit-content;max-height:min(820px,88vh);max-width:600px;margin:auto;border-radius:16px;box-shadow:0 0 0 1px var(--line2)}.grab{display:none}.sheet-hd{padding-top:16px}.sheet-hd .x{top:10px}.sheet .nu-body{border-radius:0 0 16px 16px}
}
@media (min-width:1120px){.earn-row:has(.earn-more[open]){-webkit-mask:none;mask:none}}
`;

// Browser source text for this part, inside the page's one function (see portal-look-cards.js CARDS_JS): the arrows and soft
// edges of a row, how many dates the rail holds, one marked date in the full list, the finger that pulls the list down, and
// a closed earnings card that comes back into view. Without it every card, link and list still works.
export const TOP_JS = `
  // Next up and Earnings (portal-look-top.js).
  (function () {
    var each = function (list, f) { Array.prototype.forEach.call(list, f); };
    var wide = function () { return window.innerWidth >= 1120; };
    var rows = D.querySelectorAll(".nus:not(.up)>.strip,.earn-row");
    var ends = function (r) {
      var a = r.scrollLeft > 3, b = r.scrollLeft + r.clientWidth < r.scrollWidth - 3, s = r.parentNode.querySelector(".ar");
      r.classList.toggle("l", a); r.classList.toggle("r", b);
      if (s) { s.hidden = !a && !b; s.children[0].disabled = !a; s.children[1].disabled = !b; }
    };
    each(rows, function (r) {
      r.addEventListener("scroll", function () { ends(r); }, { passive: true });
      each(r.parentNode.querySelectorAll(".ar button"), function (b) {
        b.addEventListener("click", function () {
          var c = r.children, w = c.length > 1 && c[1].offsetWidth ? c[1].offsetLeft - c[0].offsetLeft : r.clientWidth;
          r.scrollBy({ left: Number(b.dataset.side) * w * Math.max(1, Math.floor(r.clientWidth / w)), behavior: reduce ? "auto" : "smooth" });
        });
      });
    });
    // The rail: as many whole dates as the window has room for, then how many more there are.
    var up = D.querySelector(".nus.up"), tile = up && up.querySelector(".ec.more"), rail = up && up.parentNode;
    var fit = function () {
      if (!tile || !up.offsetParent) return;
      var cs = up.querySelectorAll(".ec:not(.more)"), n = Number(tile.dataset.n), shown = cs.length;
      each(cs, function (c) { c.hidden = false; });
      var low = function () { return up.getBoundingClientRect().bottom - rail.getBoundingClientRect().top + rail.scrollTop > window.innerHeight - 10; };
      tile.hidden = shown >= n;
      if (low()) tile.hidden = false;
      while (shown > 1 && low()) cs[--shown].hidden = true;
      tile.firstElementChild.textContent = n - shown + (n - shown === 1 ? " more date" : " more dates");
    };
    var size = function () { fit(); each(rows, ends); };
    size();
    window.addEventListener("resize", size);
    if (D.fonts && D.fonts.ready) D.fonts.ready.then(size);

    // The full list: only the date that was tapped is marked, and the keyboard stays in the list while it is open.
    if (sheet && bd) {
      each(D.querySelectorAll("[data-sheet]"), function (a) {
        a.addEventListener("click", function () { each(sheet.querySelectorAll(".flash"), function (r) { r.classList.remove("flash"); }); });
      });
      D.addEventListener("focusin", function (e) { if (sheet.classList.contains("on") && !sheet.contains(e.target)) sheet.focus({ preventScroll: true }); });
      var body = sheet.querySelector(".nu-body"), hit = null;
      sheet.addEventListener("touchstart", function (e) {
        var q = e.touches[0];
        hit = e.touches.length > 1 || wide() ? null : { x: q.clientX, y: q.clientY, at: Date.now(), d: 0, on: false, ok: !body.contains(e.target) || body.scrollTop <= 0 };
      }, { passive: true });
      sheet.addEventListener("touchmove", function (e) {
        if (!hit || !hit.ok) return;
        var q = e.touches[0], x = Math.abs(q.clientX - hit.x), y = q.clientY - hit.y;
        if (!hit.on && (x > 9 || y < -4)) { hit.ok = false; return; }
        if (y > 6) hit.on = true;
        if (!hit.on) return;
        hit.d = Math.max(0, y - 6);
        sheet.style.transition = "none";
        sheet.style.transform = "translateY(" + hit.d + "px)";
        if (e.cancelable) e.preventDefault();
      }, { passive: false });
      var drop = function () {
        if (!hit) return;
        var h = hit;
        hit = null;
        if (!h.on) return;
        sheet.style.transition = "";
        sheet.style.transform = "";
        if (h.d > 110 || (h.d > 30 && h.d / Math.max(1, Date.now() - h.at) > 0.55)) sheet.querySelector(".x").click();
      };
      sheet.addEventListener("touchend", drop);
      sheet.addEventListener("touchcancel", drop);
    }

    // An earnings card: opened on a laptop it fills the row, so the row moves to it; closed again, its top comes back.
    each(D.querySelectorAll(".earn-more"), function (d) {
      var card = d.parentNode, row = d.closest(".earn-row"), b = card.querySelector(".earn-up");
      if (b) b.addEventListener("click", function () { d.open = false; d.firstElementChild.focus({ preventScroll: true }); });
      d.addEventListener("toggle", function () {
        if (row) {
          if (wide()) row.scrollTo({ left: card.offsetLeft - row.offsetLeft, behavior: "instant" });
          ends(row);
        }
        if (d.open) return;
        var edge = 8, y = card.getBoundingClientRect().top;
        each(D.querySelectorAll(".phead,.modes"), function (h) { edge = Math.max(edge, h.getBoundingClientRect().bottom + 8); });
        if (y < edge) window.scrollBy({ top: y - edge - 42, behavior: reduce ? "auto" : "smooth" });
      });
    });
  })();
`;
