// The newer look's story cards (switch LOOK): the cards of Coverage and Auxiliary and of every other page that lists items,
// the opened story and its grade scale. The base style is portal-look-base.js; the colours are its variables.
// cardFor(look) is how a view gets its card: const card = cardFor(vctx.look). Off, that is portal-html.js itemCard, so the
// page is as before. The options are itemCard's, and four more, each markup or "":
//   copies    the copies folded under the story (portal-feed.js dupsBlock); they stand after the tags
//   under     lines that belong to the card (Search's match, a link to the record); they stand before the tags
//   idPrefix  text before the card's id, for a card that is in the page twice
// What a card says is worked out in itemCard, for both looks; only the drawing is here. A row may carry two more texts:
// card_line, shown in place of the grader's note, and card_watch, the one dated line, bold with a dot of the grade's colour.
// The headline is the only link to the article on a card. The arrow, or a tap on the card, opens the grade scale.
import { html, itemCard, zoneFor } from "./portal-html.js";
import { figures } from "./portal-look-figures.js";
import { logoTries } from "./portal-look-ring.js";

const CHEVRON = html`<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M1.5 4 6 8.5 10.5 4"/></svg>`;
export const ARROW = html`<svg viewBox="0 0 13 10" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M0 5h11M7.5 1 11.5 5l-4 4"/></svg>`;
const KNOB = html`<svg viewBox="0 0 15 8" aria-hidden="true"><path d="M0 4h15" stroke="currentColor" stroke-width="1.4"/><circle cx="9.500" cy="4" r="3" fill="currentColor"/></svg>`;

const HOUR = 3_600_000;
// "38 min ago", "3 h ago", "2 days ago".
function ageWords(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60), d = Math.floor(h / 24);
  return h < 24 ? `${h} h ago` : `${d} ${d === 1 ? "day" : "days"} ago`;
}

// The reader's own label where there is no grade of theirs: the app's and the phone page's buttons still give one. It is the
// only sign on the card that the reader judged it, and what "Remove label" takes away. "Too high" and "too low" speak of the
// grade, the others of the story. The page's script writes its messages in the same paragraph, in place of this.
const markedLine = (word) => (!word ? "" : /^too /.test(word) ? `You marked the grade ${word}` : `You marked this ${word}`);

const TOUCH = /^→ /; // a badge that names a company the news also reaches ("→ TST +")

export function lookCard(row, { copies = "", under = "", idPrefix = "", ...options } = {}) {
  const extra = options.extra || {}, now = options.now ?? Date.now();
  const badges = Array.isArray(extra.badges) ? extra.badges : [];
  const touches = [...new Set(badges.filter((b) => typeof b === "string" && TOUCH.test(b)))];
  const draw = (c) => {
    // The number is the owner's grade once there is one; both then stand in a line under the text.
    const graded = c.ownerScore !== null;
    const own = graded ? zoneFor(c.ownerScore) : null;
    const age = now - c.seen;
    const when = Number.isFinite(age) ? html`${c.src ? ", " : ""}<span${age < HOUR ? html` class="new"` : ""}>${ageWords(age)}</span>` : "";
    const line = row.card_line || row.why;
    return html`<article class="card${c.aux ? " aux" : ""}" id="${idPrefix}${c.aux ? "a" : "i"}${c.itemId}"><div class="ic z-${own ? own.band : c.bandCls}${graded ? " graded" : ""}">
<div class="ct"><div class="av"${logoTries(c.name, { ticker: c.aux ? "" : c.shownTicker, picture: c.picture })}>${c.picture}</div><div class="who"><div class="name"><b>${c.name || "(unnamed)"}</b>${
  c.chip ? html` <span class="tk">${c.chip}</span>` : c.tHref ? html` <a class="tk" href="${c.tHref}">${c.shownTicker}</a>` : c.shownTicker ? html` <span class="tk">${c.shownTicker}</span>` : ""}</div>
<div class="src">${c.src}${when}</div></div>
<div class="score"><span class="n">${graded ? c.ownerScore : c.score === null ? "" : c.score}</span><span class="b"><span class="w">${own ? own.label : c.bandWord}</span>${KNOB}</span><span class="you" hidden>${c.you}</span></div></div>
<h3 class="hl">${c.href ? html`<a href="${c.href}" target="_blank" rel="noopener noreferrer">${c.title}</a>` : c.title}</h3>
${line ? html`<p class="why">${figures(line)}</p>` : ""}
<p class="both"${graded ? "" : html` hidden`}>${c.score === null ? "" : `Claude ${c.score}, `}<b>${c.you}</b></p>
${under}
<div class="btm">${row.card_watch ? html`<p class="wt">${row.card_watch}</p>` : ""}<div class="foot">${c.tags}${
  touches.map((t) => html`<span class="to">${ARROW}${t.replace(TOUCH, "")}</span>`)}${copies}</div><button type="button" class="gbtn" aria-expanded="false" hidden>${CHEVRON}<span class="vh">${graded ? "Edit grade" : "Grade"}</span></button></div>
${row.full_title ? html`<p class="ft">Full title: ${row.full_title}</p>` : ""}${c.panel}
<p class="status" aria-live="polite">${markedLine(c.labelled)}</p>
${c.remover}<button type="button" class="shut" hidden>Close${CHEVRON}</button></div></article>`;
  };
  return itemCard(row, { ...options, extra: { ...extra, badges: badges.filter((b) => !touches.includes(b)) }, draw });
}
export const cardFor = (look) => (look === true ? lookCard : itemCard);

// Weight by band, from the class of the grade: --hw --hs the headline's weight and size, --nw --ns the number's; on a laptop
// a lower band is also a little narrower. A Lead always outranks a Digest at a glance.
export const CARDS_STYLE = `
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.ic{--hw:560;--hs:17.5px;--nw:540;--ns:29px}.ic.z-lead{--hw:680;--hs:20.5px;--nw:600;--ns:39px}.ic.z-digest{--hw:610;--hs:18.5px;--nw:570;--ns:34px}.ic:is(.z-reject,.z-data,.z-duplicate,.z-covered){--hw:460;--hs:17px;--nw:460;--ns:26px}
.card:has(>.ic){padding-bottom:5px}.js .card>.ic{cursor:pointer}.js .ic :is(.gp,.rm,.dups,.status){cursor:auto}
.ct{display:flex;align-items:flex-start;gap:10px;min-height:46px}
.av{position:relative;flex:none;width:36px;height:36px}.av>.pic{position:absolute;inset:0}
.av .co{position:absolute;right:-4px;bottom:-4px;width:18px;height:18px;border-radius:50%;box-shadow:0 0 0 2px var(--card)}.av .co .pic{position:absolute;inset:0}
.who{min-width:0}.name{display:flex;align-items:baseline;gap:6px;min-width:0}.name b{font-weight:600;font-size:15px;line-height:1.36;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tick,.tk{color:var(--text2);font-size:13px;font-weight:500;white-space:nowrap;text-decoration:none}a.tk:hover,a.tick:hover{color:var(--text);text-decoration:underline}
.src{font-size:13px;line-height:1.36;color:var(--text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ct .who{flex:1}.ct .name{display:block;line-height:1.3}.ct .name b,.ct .src{white-space:normal;overflow-wrap:anywhere}.ct .tk{position:relative}.ct a.tk::before{content:"";position:absolute;inset:-13px -8px}.src .new{color:var(--ember);font-weight:600}.src span{white-space:nowrap}
.ct .score{flex:none;display:flex;flex-direction:column;align-items:flex-end;margin-top:-3px;color:var(--zc);text-align:right}
.score .n{font:var(--nw) var(--ns)/.86 var(--f-head);letter-spacing:-.04em;margin-right:-.02em;padding-top:2px;font-variant-numeric:tabular-nums lining-nums}.score .n:empty{display:none}
/* the grade's colour: a soft wash from the score's corner, and the number light to deep. A Reject, a duplicate and the rest have the
   number's flat colour and no wash. It follows the class of the grade, so also a grade given on the page */
.ic{--n1:var(--zc);--n2:var(--zc)}.ic.z-lead{--n1:var(--lead-n1);--n2:var(--lead-n2)}.ic.z-digest{--n1:var(--digest-n1);--n2:var(--digest-n2)}.ic.z-borderline{--n1:var(--border-n1);--n2:var(--border-n2)}
.score .n{background:linear-gradient(180deg,var(--n1) 15%,var(--n2) 92%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}
.card:has(>.ic.z-lead){--w1:var(--lead-w1);--w2:var(--lead-w2)}.card:has(>.ic.z-digest){--w1:var(--digest-w1);--w2:var(--digest-w2)}.card:has(>.ic.z-borderline){--w1:var(--border-w1);--w2:var(--border-w2)}
.card:has(>.ic:is(.z-lead,.z-digest,.z-borderline)){background:radial-gradient(68% 165px at 100% 0,var(--w1),var(--w2) 45%,transparent 100%),var(--card)}
/* a Lead's fine gold edge, brightest at the score's corner */
.card:has(>.ic.z-lead)::before{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;pointer-events:none;background:linear-gradient(245deg,var(--edge-1),var(--edge-2) 34%,var(--edge-3) 66%,transparent);-webkit-mask:linear-gradient(var(--on-logo) 0 0) content-box exclude,linear-gradient(var(--on-logo) 0 0);mask:linear-gradient(var(--on-logo) 0 0) content-box exclude,linear-gradient(var(--on-logo) 0 0)}
.score .b{display:flex;align-items:center;gap:5px;margin-top:3px;font-size:12.5px;line-height:1.25;font-weight:600;white-space:nowrap}.score .b svg{width:15px;height:8px;opacity:.75}
.card .ic .hl{margin:7px 0 0;font:var(--hw) var(--hs)/1.17 var(--f-head);letter-spacing:-.011em;text-wrap:balance}
.ic>.why{line-height:1.42;letter-spacing:-.004em}
.both{margin:7px 0 0;font-size:14px;font-weight:500;color:var(--text2)}.both b{font-weight:600;color:var(--zc)}
.ic>.meta{margin:7px 0 0}.ic>.meta a{display:inline-block;padding:6px 0;margin:-6px 0}
.btm{position:relative}.wt{position:relative;margin:7px 0 0;padding-left:18px;font-size:14px;line-height:1.35;font-weight:500;color:var(--text)}.wt::before{content:"";position:absolute;left:2px;top:6px;width:7px;height:7px;border-radius:50%;background:var(--zc)}
.foot{display:flex;flex-wrap:wrap;align-items:center;gap:5px 12px;min-height:33px;margin-top:1px;padding:7px 40px 7px 0;font-size:13px;line-height:19px}
.foot :is(.tag,.badge){display:inline;font-size:inherit;min-height:0;color:var(--text3);white-space:normal;overflow-wrap:anywhere}.foot :is(.badge,.when){color:var(--text2)}
.to{display:inline-flex;align-items:center;gap:4px;font-weight:560;color:var(--text2);white-space:nowrap}.to svg{width:12px;height:9px}
.gbtn{position:absolute;right:-14px;bottom:-5px;width:50px;height:46px;display:grid;place-items:center;padding:0;border:0;background:none;color:var(--text2)}.gbtn:hover{color:var(--text)}.gbtn svg,.shut svg{width:12px;height:12px;transition:transform .3s}.ic.open .gbtn svg,.shut svg{transform:rotate(180deg)}.gbtn:focus-visible{outline-offset:-6px;border-radius:12px}
/* the copies of a story: a word among the tags, their list under them */
.dups,.copies{color:var(--text2);font-size:13px}.foot :is(.dups,.copies)>summary{position:relative;display:inline;min-height:0;font-weight:400;color:var(--text2)}.foot :is(.dups,.copies)>summary::before{content:"";position:absolute;inset:-13px -8px}.foot :is(.dups,.copies)>summary:hover{color:var(--text);text-decoration:underline;text-decoration-color:var(--under);text-underline-offset:3px}.foot :is(.dups,.copies)>summary::after{display:none}
.foot :is(.dups,.copies)[open]{flex:1 0 100%;margin-right:-40px}.foot:has(>[open])~.gbtn{bottom:auto;top:-6px}
.dups ul,.copies ul{list-style:none;margin:5px 0 4px;padding:0}.col .dups li,.col .copies li{margin:0;padding:8px 0;border-top:1px solid var(--line);font-size:13.5px;line-height:1.42;color:var(--text3)}.dups li a,.copies li a{position:relative;padding:8px 0;color:var(--body)}.dups .meta,.copies .meta{margin:0 0 4px}
/* a duplicate is short until it is opened: the top row and the headline as ever; the note (or its line), the dated line and
   the tags wait. The arrow stands at the card's corner, beside the headline. Without script the whole card shows. A grade of the
   reader's gives it that grade's class, so it is a card like the others */
.js .card:has(>.ic.z-duplicate:not(.open)){padding-bottom:13px}.js .ic.z-duplicate:not(.open)>:is(.why,.both,.meta),.js .ic.z-duplicate:not(.open) :is(.wt,.foot){display:none}
.js .card .ic.z-duplicate:not(.open)>.hl{padding-right:34px}.js .ic.z-duplicate:not(.open)>.btm{position:static;margin:0}.js .ic.z-duplicate:not(.open) .gbtn{right:0;bottom:0}
/* the opened story: today's scale, part for part. --zc is the zone's colour */
.js .gp{display:grid;grid-template-rows:0fr;transition:grid-template-rows .36s var(--ease)}.js .ic.open .gp{grid-template-rows:1fr}
.js .gp>.gpi{overflow:hidden;min-height:0;visibility:hidden;padding-top:0;padding-bottom:0;transition:visibility .36s,padding .36s var(--ease)}.js .ic.open .gp>.gpi{visibility:visible;padding:14px 12px 12px}.js .ic.open .gp{margin-top:3px}
.gpi{padding:14px 12px 12px;border-radius:12px;background:var(--inset);box-shadow:inset 0 0 0 1px var(--line)}
.ro{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-height:44px}.ro .v{min-width:56px;font:700 32px/1 var(--f-head);letter-spacing:-.03em;color:var(--zc,var(--text));font-variant-numeric:tabular-nums lining-nums}
.zone{display:inline-flex;align-items:center;min-height:26px;padding:0 11px;border-radius:999px;border:1px solid currentColor;font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--zc,var(--text2))}.zone:empty{display:none}.zone.pop{animation:zpop .22s cubic-bezier(.34,1.56,.64,1)}@keyframes zpop{0%{transform:scale(.82)}}
.delta{padding:4px 10px;border-radius:8px;background:var(--hover);font-size:13px;font-weight:600;color:var(--text2);white-space:nowrap;font-variant-numeric:tabular-nums}.delta.up{color:var(--text)}.delta.dn{color:var(--c-data)}
.mean{margin:7px 0 0;min-height:20px;font-size:13.5px;color:var(--text2)}.gdir{margin:0;min-height:17px;font-size:12.5px;line-height:17px;color:var(--text3)}.gdir[hidden]{display:block!important;visibility:hidden}
.sl{position:relative;margin:12px 4px 2px}.sl.on{height:66px;margin-top:10px;touch-action:pan-y;cursor:pointer;-webkit-user-select:none;user-select:none}.sl.on::before{content:"";position:absolute;inset:0 -14px}.sl.on>*{pointer-events:none}.sl input[type=number]{width:6em}
.sl .zn{position:absolute;top:-1px;height:16px;font-size:12px;line-height:16px;letter-spacing:.06em;text-transform:uppercase;font-weight:600;text-align:center;color:var(--text3);white-space:nowrap}.sl .zn.lead{color:var(--c-lead)}
.sl .trk{position:absolute;left:0;right:0;top:30px;height:6px;border-radius:6px;overflow:hidden;background:var(--hover)}
.sl .zs{position:absolute;top:0;bottom:0;opacity:.3}.sl .zs.lead{background:var(--c-lead);opacity:.42}.sl .zs.digest{background:var(--c-digest);opacity:.36}.sl .zs.borderline{background:var(--c-border)}.sl .zs.reject{background:var(--c-reject);opacity:.26}.sl .zs.data{background:var(--c-data);opacity:.34}
.sl .dl{position:absolute;top:28px;height:10px;border-radius:6px;background:var(--zc)}
.sl .tk{position:absolute;top:24px;width:1px;height:18px;margin-left:-.5px;background:var(--line2)}.sl .tk.mj{top:19px;height:28px;width:2px;margin-left:-1px;border-radius:2px;background:var(--text3)}.sl .tk.flash{animation:zflash .26s}@keyframes zflash{0%{background:var(--text)}}
.sl .num,.sl .cl{position:absolute;top:49px;transform:translateX(-50%);font-size:12px;line-height:16px;font-weight:500;color:var(--text3);white-space:nowrap;font-variant-numeric:tabular-nums}.sl .cl{font-weight:700;color:var(--text)}
.sl .cm{position:absolute;top:28px;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:var(--card);border:2px solid var(--text)}
.sl .th{position:absolute;top:33px;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:var(--text);box-shadow:0 0 0 3px var(--card);transition:transform .14s var(--ease)}.sl.drag .th{transform:scale(1.15)}.sl.on:has(input:focus-visible) .th{box-shadow:0 0 0 3px var(--card),0 0 0 5px var(--focus)}
.sl.on input[type=range]{position:absolute;left:0;top:8px;width:100%;height:50px;margin:0;opacity:0}
.note{margin-top:12px}.note textarea{display:block;width:100%;height:44px;min-height:44px;max-height:180px;line-height:22px;padding:11px 12px;resize:none;overflow-y:hidden}
.act{display:flex;align-items:center;gap:10px;margin-top:10px}.step{display:inline-flex;border-radius:12px;box-shadow:inset 0 0 0 1px var(--line2)}
.step button{width:44px;height:44px;border:0;background:none;font-size:20px;line-height:1;border-radius:12px 0 0 12px}.step button+button{width:45px;border-left:1px solid var(--line2);border-radius:0 12px 12px 0}.step button:hover{background:var(--hover)}
.act .go{flex:1;margin-left:4px;border-radius:12px;font-weight:700}
.ic>.status{margin:2px 0 7px}.ic.open>.status{margin-top:9px}
.rm summary{display:inline-flex;font-size:13.5px;font-weight:400;text-decoration:underline;text-decoration-color:var(--under);text-underline-offset:3px}.rm{margin:4px 0 0 2px}.rmq{margin:0 0 10px;font-size:14px;color:var(--text2)}.rm[open]{margin-bottom:12px}.js .ic:not(.open)>.rm{display:none}
.ft{margin:4px 0 8px;font-size:13.5px;line-height:1.42;color:var(--text2);overflow-wrap:anywhere}.js .ic:not(.open)>.ft{display:none}
.shut{display:none;align-items:center;justify-content:center;gap:9px;width:100%;height:48px;margin:0;padding:0;border:0;border-top:1px solid var(--line);background:none;font-weight:600;font-size:14.5px;color:var(--text2)}.ic.open>.shut{display:flex;margin-top:12px}.ic.open>:is(.status:not(:empty),.rm)+.shut{margin-top:4px}.shut:hover{color:var(--text)}
/* a short list of its own keeps the cards' gaps */
.second>.dups{margin:0 0 9px;padding:2px 14px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}.second>.dups ul{margin:0}.second>.dups li:first-child{border-top:0}.second>.dups b{font:640 15px/1 var(--f-head);color:var(--text)}
/* a finger: one line of headline is a larger target too, as it is the only way to the article. It grows into free space only: the
   grade's word above it at the right, and the note under it, open the scale */
@media (max-width:1119px){.hl a{position:relative}.hl a::before,.hl a::after{content:"";position:absolute;inset:-3px 112px 0 0}.hl a::after{inset:0 0 -3px}.sl .zn.sm,.sl .num.near{visibility:hidden}.act .lnk.rs{display:none}}
@media (max-width:374px){.gpi .ro{gap:9px}.ro .v{min-width:48px}.zone{padding:0 9px}.sl .zn{letter-spacing:.02em}}
@media (max-width:339px){.sl .zn{font-size:11px;letter-spacing:0}}
@media (min-width:1120px){
.ic{--hs:19px;--ns:34px;position:relative}.ic.z-lead{--hs:28px;--ns:50px}.ic.z-digest{--hs:22px;--ns:41px}.ic:is(.z-reject,.z-data,.z-duplicate,.z-covered){--hs:18px;--ns:29px}
.card:has(>.ic){width:91%;padding-bottom:6px;transition:width .55s var(--ease)}.card:has(>.ic.z-lead){width:100%}.card:has(>.ic.z-digest){width:96%}.card:has(>.ic:is(.z-reject,.z-data,.z-duplicate,.z-covered)){width:86%}
.ct{gap:12px;min-height:38px;padding-right:110px}.ct .score{position:absolute;right:0;top:2px;margin-top:-3px}.name b{font-size:15.5px}.ct .src{font-size:13.5px}.ct .tk{font-size:13.5px}
.card .ic .hl{margin-top:9px;padding-right:104px;line-height:1.16}.ic>.why{max-width:46em;font-size:15.5px;line-height:1.46}
.btm{display:flex;flex-wrap:wrap;align-items:center;gap:0 18px;margin-top:7px}.wt{margin:0;font-size:13.5px}.foot{flex:1;min-width:min(100%,240px);min-height:36px;margin:0;font-size:13.5px}.gbtn{right:-20px}
.js .card:has(>.ic.z-duplicate:not(.open)){padding-bottom:16px}.js .card .ic.z-duplicate:not(.open)>.hl{padding-right:104px}.js .ic.z-duplicate:not(.open) .gbtn{right:-20px;bottom:-13px}
.js .ic.open .gp>.gpi{padding:16px 16px 14px}.ro .v{font-size:36px}.delta{margin-left:auto}.mean,.gdir,.gdir[hidden]{display:inline-block!important}.mean{margin:8px 14px 0 0}.gdir{font-size:13px}.sl.on{margin-top:14px}.sl .zn{letter-spacing:.09em}.act .go{flex:none;margin-left:auto}
.shut{margin-bottom:-2px}.dups{font-size:13.5px}.second>.dups{margin-bottom:12px;padding:4px 22px}
}
@media (min-width:1120px) and (max-width:1276px){.ic.z-lead{--hs:24px}.ic.z-digest{--hs:21px}}
`;

// Browser source text for this part, inside the page's one function and after the pager: every name of PAGE_JS
// (portal-shell.js) is in reach. The cards the pager appends later reach gradeCard and logos by themselves.
//   A card: a tap beside its links, fields and lists opens and closes it, never while words are selected; a tap on the number
//   also brings the scale into view; Close and Escape close it. After a grade (gradeCard writes "You N") the number, its word,
//   its colour and the line with both grades follow, here and wherever that text is written.
//   A finger on a scale: sideways slides, with the scale's pull at the notches; up and down scrolls the page; a tap lands
//   where it was aimed. One set of listeners for every scale of the page: it moves the range input, which does the rest.
export const CARDS_JS = `
  // Cards (portal-look-cards.js).
  // The rail's numbers are those of the cards on the page, as they stand: after a grade given here, and after Load more. The
  // page's first ones are the same count (portal-look-top.js railBlock).
  var sums = function () {
    var sum = D.querySelector(".rail .sum"), n = {};
    if (!sum || !sum.firstChild) return;
    D.querySelectorAll("article.card > .ic").forEach(function (c) { var z = /\\bz-([a-z]+)/.exec(c.className), b = z && (z[1] === "data" ? "reject" : z[1]); n[b] = (n[b] || 0) + 1; });
    sum.textContent = "";
    ["Lead", "Digest", "Borderline", "Reject"].forEach(function (w) {
      var b = w.toLowerCase(), s = el("span", "z-" + b);
      if (!n[b]) return;
      s.appendChild(el("b", "", String(n[b])));
      s.appendChild(D.createTextNode(" " + w));
      sum.appendChild(s);
    });
  };
  (function () {
  var smooth = reduce ? "auto" : "smooth";
  var face = function (card) {
    var form = card.querySelector("form.gp"), text = card.querySelector(".score .you").textContent, m = /^You (\\d+)/.exec(text);
    if (!m || !form) return;
    var z = zoneOf(Number(m[1])), both = card.querySelector(".both");
    card.querySelector(".score .n").textContent = m[1];
    card.querySelector(".score .w").textContent = z[3];
    card.className = card.className.replace(/\\bz-[a-z]+/, "z-" + z[2]);
    both.textContent = form.dataset.score === "" ? "" : "Claude " + form.dataset.score + ", ";
    both.appendChild(el("b", "", text));
    both.hidden = false;
    sums();
  };
  var reveal = function (card) {
    var bar = D.querySelector(".tabs"), low = window.innerWidth < 1120 && bar ? bar.offsetHeight : 0;
    var over = card.querySelector(".gp").getBoundingClientRect().bottom + 12 - (window.innerHeight - low);
    if (over > 0) window.scrollBy({ top: over, behavior: smooth });
  };
  var shut = function (card) {
    var head = D.querySelector(window.innerWidth < 1120 ? ".modes" : ".phead"), top = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
    var r = card.parentElement.getBoundingClientRect();
    if (r.top < top) window.scrollBy({ top: r.top - top - 6, behavior: smooth });
    openCard(card, false);
    card.querySelector(".gbtn").focus({ preventScroll: true });
  };
  var dress = function (card) {
    var you = card.querySelector(".score .you"), x = card.querySelector(".shut");
    if (card.zd || !card.zg || !you || !x) return;
    card.zd = true;
    x.hidden = false;
    x.addEventListener("click", function () { shut(card); });
    if (window.MutationObserver) new MutationObserver(function () { face(card); }).observe(you, { childList: true, characterData: true, subtree: true });
    card.addEventListener("click", function (e) {
      if (e.defaultPrevented || !e.target.closest || e.target.closest("a, button, input, textarea, details, .gp, .status") || String(window.getSelection())) return;
      var on = !card.classList.contains("open");
      openCard(card, on);
      if (on && e.target.closest(".score")) setTimeout(function () { reveal(card); }, reduce ? 0 : 380);
    });
  };
  var gradeFirst = gradeCard;
  gradeCard = function (card) { gradeFirst(card); dress(card); };
  D.querySelectorAll("article.card > .ic").forEach(dress);
  D.addEventListener("keydown", function (e) {
    var card = e.key === "Escape" && D.activeElement && D.activeElement.closest ? D.activeElement.closest(".ic.open") : null;
    if (card) shut(card);
  });
  // A finger on a scale.
  var hand = null;
  var aim = function (e) { var q = hand.sl.getBoundingClientRect(); return Math.min(100, Math.max(1, Math.round(1 + (e.clientX + hand.off - q.left) / q.width * 99))); };
  var put = function (v) { hand.last = v; hand.range.value = String(v); hand.range.dispatchEvent(new Event("input", { bubbles: true })); };
  var pull = function (v) {
    var near = function (sel, d) { var t = null; hand.sl.querySelectorAll(sel).forEach(function (n) { if (t === null && Math.abs(v - Number(n.dataset.v)) <= d) t = Number(n.dataset.v); }); return t; };
    var a = near(".tk.mj", 2), form = hand.sl.closest("form.gp"), claude = form && form.dataset.score ? Number(form.dataset.score) : null;
    if (a === null) a = near(".tk:not(.mj)", 1);
    return a !== null ? a : claude !== null && Math.abs(v - claude) <= 1 ? claude : v;
  };
  D.addEventListener("pointerdown", function (e) {
    var sl = e.target.closest ? e.target.closest(".sl.on") : null, range = sl && sl.querySelector("input[type=range]");
    if (!range || e.button || e.isPrimary === false) return;
    var q = sl.getBoundingClientRect(), th = sl.querySelector(".th"), at = q.left + (Number(range.value) - 1) / 99 * q.width - e.clientX;
    hand = { sl: sl, range: range, id: e.pointerId, x: e.clientX, y: e.clientY, on: false, mouse: e.pointerType === "mouse", off: !th.hidden && Math.abs(at) < 18 ? at : 0, last: null };
    if (!hand.mouse) return;
    e.preventDefault();
    try { sl.setPointerCapture(e.pointerId); } catch (_) {}
    range.focus({ preventScroll: true });
    if (!hand.off) put(aim(e));
  });
  D.addEventListener("pointermove", function (e) {
    if (!hand || e.pointerId !== hand.id) return;
    if (!hand.on) {
      var dx = Math.abs(e.clientX - hand.x), dy = Math.abs(e.clientY - hand.y);
      if (!hand.mouse && dy > 8 && dy > dx) { hand = null; return; }
      if (dx < (hand.mouse ? 3 : 7) || (!hand.mouse && dx < dy)) return;
      hand.on = true;
      hand.sl.classList.add("drag");
      try { hand.sl.setPointerCapture(e.pointerId); } catch (_) {}
    }
    var v = pull(aim(e));
    if (v !== hand.last) put(v);
  });
  var lift = function (e) {
    if (!hand || e.pointerId !== hand.id) return;
    if (e.type === "pointerup" && !hand.on && !(hand.mouse && hand.last !== null)) put(aim(e));
    hand.sl.classList.remove("drag");
    hand = null;
  };
  D.addEventListener("pointerup", lift);
  D.addEventListener("pointercancel", lift);
  })();
`;
