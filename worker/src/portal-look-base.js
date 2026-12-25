// The newer look (switch LOOK, look-mode.js): its colours and the base style every page inherits. Warm grey-black, flat
// surfaces and one thin border; a colour only where it says something (a grade, a kind of date, results).
// Every colour of the look is a named variable in COLORS and is written nowhere else (test/portal-look.test.js reads the other files for a literal one).
//   surfaces  --bg the page, --card, --raised (a control on the page), --inset (a box inside a card), --field, --hover
//   lines     --line round a card and between rows, --line2 round a control, --under a quiet underline
//   words     --text titles and figures, --body long text, --text2 second line, --text3 quiet notes
//   red       --red an action, --red-hi under the pointer, --red-off not ready yet, --on-red(-off) the words on it, --red-text
//   ember     --ember new within the hour, due today, and the mark of the current tab; nothing else
//   tab       --tab the lit part of the current tab's icon
//   grades    --c-lead --c-digest --c-border --c-reject --c-data --c-wait, as the zones; .z-* sets --zc from them. A story card
//             takes its grade's colour: --*-n1 to --*-n2 the number, light to deep, --*-w1 to --*-w2 the wash from its corner,
//             --edge-1 to --edge-3 a Lead's fine edge
//   gold      --gold earnings and investor days in Next up; --sky talks, conferences and meetings there; --teal earnings cards
//   chosen    --sel and --on-sel a chosen filter; --go-1 to --go-3 the chosen list, For You or Latest
//   ring      --ag-1 and --ag-2 the ring round a logo that has no colour of its own (portal-look-ring.js reads the others)
import { FONT_CSS } from "./portal-icons.generated.js";

export const LOOK_BG = "#181716"; // the same colour as --bg, for the phone's status bar
export const COLORS = `:root{--bg:${LOOK_BG};--card:#222120;--raised:#2b2a29;--inset:#1c1b1a;--field:#181716;--hover:#302f2e;
--line:#2e2d2c;--line2:#464442;--under:#6e6b68;--text:#e0deda;--body:#d0ceca;--text2:#afada9;--text3:#9c9a96;
--red:#c43a32;--red-hi:#cc433b;--red-off:#432a27;--on-red:#f8f4f2;--on-red-off:#b39f9b;--red-text:#e39a91;--ember:#e0915a;--tab:#dc6b45;
--c-lead:#efc266;--c-digest:#83b4f7;--c-border:#a8c4b2;--c-reject:#a19c98;--c-data:#cb9d8c;--c-wait:#9c9a96;--good:#a9c7a4;
--sel:#c6c4c0;--on-sel:#222120;--focus:#e0deda;--scrim:rgba(12,12,11,.66);--logo-line:rgba(224,223,219,.14);
--dot:#d9d3ca;--dot-red:#d5493d;--dot-veil:rgba(0,0,0,.35);
--lead-n1:#f6dda6;--lead-n2:#e2ae58;--lead-w1:rgba(226,172,78,.2);--lead-w2:rgba(226,172,78,.072);--edge-1:rgba(240,198,112,.62);--edge-2:rgba(232,186,98,.26);--edge-3:rgba(232,186,98,.07);
--digest-n1:#b9d7ff;--digest-n2:#669ff0;--digest-w1:rgba(84,146,240,.25);--digest-w2:rgba(84,146,240,.09);--border-n1:#c6dccd;--border-n2:#93b5a0;--border-w1:rgba(130,180,150,.13);--border-w2:rgba(130,180,150,.045);
--gold:#e8c77b;--gold-line:rgba(232,199,123,.55);--gold-soft:rgba(232,199,123,.13);--on-gold:#241c08;--on-gold-2:#4a3a14;--sky:#a5c8f5;--sky-soft:rgba(110,165,240,.15);--sky-line:rgba(130,178,245,.42);
--teal:#8fe0cd;--teal-soft:rgba(95,205,182,.17);--teal-off:rgba(95,205,182,.09);--teal-line:rgba(95,205,182,.5);--teal-wash:rgba(70,190,165,.095);--teal-1:rgba(95,205,182,.75);--teal-2:rgba(95,205,182,.12);
--go-1:#c02c33;--go-2:#c2452a;--go-3:#de6c30;--ag-1:#96938e;--ag-2:#e0deda;
--on-logo:#fff;--logo-light:#f4f6fa;--logo-dark:#17191d;--logo-self:#fff;
--t0:#1f4f8f;--t1:#6b2e7a;--t2:#8a3b1e;--t3:#1e6b5c;--t4:#5a4a9e;--t5:#9a2f45;--t6:#2f5e8a;--t7:#6a5212;--t8:#3b6b1f;--t9:#4a4f63}
`;

// Sizes. --rail the laptop's left column, --cw the reading column, --gut the phone's side gap, --dock the phone's bottom bar,
// --safe the phone's own top edge, --bar the sticky switch.
const SIZES = `:root{--rail:0px;--gut:8px;--pad:14px;--safe:env(safe-area-inset-top,0px);--dock:calc(72px + env(safe-area-inset-bottom,0px));--bar:62px;--ease:cubic-bezier(.2,.8,.2,1);
--f-ui:'Inter','Inter Variable',system-ui,-apple-system,'Segoe UI Variable Text','Segoe UI',Roboto,sans-serif;
--f-head:'Inter Tight','Inter','Inter Variable',system-ui,-apple-system,'Segoe UI Variable Display','Segoe UI',Roboto,sans-serif;color-scheme:dark}
`;

export const BASE_STYLE = `${FONT_CSS}
${COLORS}${SIZES}*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
/* a jump to a card, and the keyboard, stop clear of the bars that stay (Coverage and Auxiliary; Add news has its own) */
html:has(.modes){scroll-padding:calc(var(--safe) + var(--bar) + 8px) 0 calc(var(--dock) + 8px)}
html{background:var(--bg);-webkit-text-size-adjust:100%;scrollbar-color:var(--line2) var(--bg)}
body{margin:0;min-height:100%;color:var(--text);font:400 15px/1.45 var(--f-ui);font-feature-settings:'cv11','ss03';-webkit-font-smoothing:antialiased;overflow-x:hidden}
a{color:inherit;text-decoration:underline;text-decoration-thickness:1px;text-decoration-color:var(--under);text-underline-offset:3px}a:hover{text-decoration-color:var(--text)}
button,input,select,textarea{font:inherit;color:inherit}button{cursor:pointer}[hidden]{display:none!important}
:focus{outline:none}:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:6px}
.dots{position:fixed;left:0;top:0;width:100%;height:100%;z-index:0;pointer-events:none}
/* on a phone the dots fade in below its top strip, which has none, so the strip and the page meet without an edge */
@media (max-width:1119px){.dots{--fade:linear-gradient(to bottom,transparent var(--safe),var(--dot-veil) calc(var(--safe) + 40px),black calc(var(--safe) + 120px));-webkit-mask-image:var(--fade);mask-image:var(--fade)}}
.app{position:relative}
/* the phone's own top strip, solid once the page is scrolled */
.app::before{content:"";position:fixed;z-index:6;top:0;left:0;right:0;height:var(--safe);background:var(--bg);opacity:0;pointer-events:none}.stuck .app::before{opacity:1}

/* mark, name, date, search. The mark reaches 5 px over its row above and below, and takes no height from the page for it (its margin,
and the row lowered by as much on its line); on a phone its tip stands a little left of the words below. In it is a
strip of columns 40 px high, of which the second shows. The first begins with 1 px of nothing, so a loop at its full 40 px does not fit
under it: it takes the second, and the still one the third. A loop less high stays in the first, unseen, and the still one takes the
second: a loop not yet here has no height, and one that failed has none or, in some browsers, that of a small box with a broken picture.
The strip is out of the flow, so its change moves nothing around it (the row's line would follow it) */
.mhead{position:relative;min-height:calc(46px + var(--safe));padding:calc(var(--safe) + 8px) 22px 0}
.brand{display:inline-grid;grid-template-columns:40px auto;gap:0 8px;margin-left:-5px;vertical-align:-5px;color:var(--text);text-decoration:none}
.mark{position:relative;overflow:hidden;width:40px;height:40px;margin:-5px 0;grid-row:span 2;align-self:center}
.mark span{position:absolute;top:0;left:-40px;width:120px;height:40px;display:flex;flex-flow:column wrap;align-content:flex-start}.mark span::before{content:"";height:1px}
.mark span::before,.mark img{display:block;flex:none;width:40px}.mark picture{flex:none}.mark span>img{height:40px}
.brand b{align-self:end;font:660 18px/1.1 var(--f-head);letter-spacing:-.01em}.brand .eyebrow{grid-column:2;margin-top:1px;font-size:13px;line-height:1.25;color:var(--text2)}
.find{position:absolute;right:8px;top:calc(var(--safe) + 6px);width:44px;height:44px;border-radius:50%;display:grid;place-items:center;color:var(--text);background:var(--card);box-shadow:inset 0 0 0 1px var(--line2)}
.find:hover{box-shadow:inset 0 0 0 1px var(--text2)}.find svg{width:22px;height:22px}

/* the page: title, switch, column, right rail */
main{padding:0 var(--gut) calc(var(--dock) + 16px)}
.phead{display:contents}
h1{font:680 33px/38px var(--f-head);letter-spacing:-.026em;margin:2px 14px 0;padding-bottom:3px;overflow-wrap:anywhere}
.phead.plain h1{margin-bottom:9px}
.modes{position:sticky;top:var(--safe);z-index:5;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;height:var(--bar);margin:0 calc(var(--gut)*-1);padding:5px var(--gut) 9px}
.modes::before{content:"";position:absolute;inset:0;background:var(--bg);box-shadow:inset 0 -1px 0 var(--line);opacity:0;z-index:-2}.stuck .modes::before,html:not(.js) .modes::before{opacity:1}
.modes::after{content:"";position:absolute;inset:5px var(--gut) 9px;border-radius:13px;background:var(--raised);box-shadow:inset 0 0 0 1px var(--line2);z-index:-1}
.modes a{position:relative;display:flex;align-items:center;justify-content:center;gap:7px;margin:4px 0;border-radius:9.5px;font:640 17px/1 var(--f-head);letter-spacing:-.006em;color:var(--text2);text-decoration:none;white-space:nowrap;transition:color .18s,background .18s}
.modes a::after{content:"";position:absolute;inset:-4px 0}.modes a:first-child{margin-left:4px}.modes a:last-child{margin-right:4px}
.modes a:hover{color:var(--text)}.modes a[aria-current]{color:var(--on-red);font-weight:700;background:linear-gradient(100deg,var(--go-1),var(--go-2) 82%,var(--go-3))}
.modes i{margin-top:2.5px;font:500 13.5px/1 var(--f-ui);font-style:normal;font-variant-numeric:tabular-nums}
.col{min-width:0}.rail{display:none}

/* headings, plain words, lists */
h2{display:flex;align-items:center;gap:9px;margin:20px 14px 8px;font:660 17px/1.25 var(--f-head);letter-spacing:-.01em}h2:has(>a){display:block}
h3{font:640 15.5px/1.3 var(--f-head);letter-spacing:-.008em;margin:14px 0 6px}
:is(.col,.col>section:not(.panel))>:is(p,ul,ol,nav,table,h3,details:not([class]),details.ref,details.copies){margin-left:14px;margin-right:14px}
p{margin:6px 0}.meta{margin:4px 0;font-size:13.5px;line-height:1.42;color:var(--text3);overflow-wrap:anywhere}.empty{color:var(--text2)}.quiet{color:var(--text2)}
.sub{margin:14px 14px 6px;font:640 15.5px/1.3 var(--f-head)}.sub strong{font-weight:inherit}
.fig{font-weight:560;color:var(--text);white-space:nowrap}.why{margin:6px 0 0;color:var(--body);overflow-wrap:anywhere;text-wrap:pretty}.snip{color:var(--body);overflow-wrap:anywhere}
ul,ol{padding-left:18px}li{margin:4px 0;overflow-wrap:anywhere}li::marker{color:var(--text3)}
ul.names{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:0 18px}ul.names li{margin:0}ul.names a{display:inline-flex;min-height:44px;align-items:center;font-weight:560}
ul.coming .when{font-weight:600;color:var(--text)}ul.coming,ul.registers,ul.failing,ul.series{color:var(--body)}
ul.days .missing{color:var(--text3);min-height:44px;display:inline-flex;align-items:center;font-size:13.5px}
table{border-collapse:collapse;max-width:100%}td,th{padding:7px 10px 7px 0;border-bottom:1px solid var(--line);text-align:left;font-variant-numeric:tabular-nums}th{font-weight:600;color:var(--text2);font-size:13.5px}
mark{background:none;color:var(--text);font-weight:640;text-decoration:underline;text-decoration-color:var(--under);text-underline-offset:3px}
summary{min-height:44px;display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:560;color:var(--text2);list-style:none}summary::-webkit-details-marker{display:none}summary:hover{color:var(--text)}
.col details:not([class])>summary::after,.range summary::after,.copies>summary::after,.dups>summary::after,.ref>summary::after,.earn-sec>summary::after{content:"";width:7px;height:7px;margin:-4px 0 0 3px;border:solid currentColor;border-width:0 1.6px 1.6px 0;transform:rotate(45deg);transition:transform .2s}
.col details[open]:not([class])>summary::after,.range details[open]>summary::after,details.copies[open]>summary::after,details.dups[open]>summary::after,details.ref[open]>summary::after,details.earn-sec[open]>summary::after{transform:rotate(225deg);margin-top:4px}

/* a card and a panel: one flat surface, one thin border */
.card,.panel{position:relative;margin:0 0 9px;border-radius:11px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line)}
.card{padding:13px 14px}p+:is(.card,.panel){margin-top:9px}.panel{padding:13px 14px}
.panel :is(h2,h3){margin:0 0 8px}
.card .top{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;font-size:13.5px;color:var(--text2)}
.card .top .tk{font-weight:600;color:var(--text)}.card .top .score{font:680 17px/1 var(--f-head);color:var(--zc,var(--text));font-variant-numeric:tabular-nums}
.band,.ev{color:var(--text2)}
.badge,.tag{display:inline-flex;align-items:center;min-height:21px;font-size:13px;color:var(--text2);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card h3{margin:7px 0 0;font:600 18px/1.2 var(--f-head);letter-spacing:-.011em;overflow-wrap:anywhere;text-wrap:pretty}
.card h3 a{display:block;padding:2px 0;margin:-2px 0;text-decoration:none}.card h3 a:hover{text-decoration:underline;text-decoration-thickness:1px;text-decoration-color:var(--under);text-underline-offset:.16em}
.z-lead{--zc:var(--c-lead)}.z-digest{--zc:var(--c-digest)}.z-borderline{--zc:var(--c-border)}.z-reject{--zc:var(--c-reject)}.z-data{--zc:var(--c-data)}.z-waiting,.z-duplicate,.z-covered{--zc:var(--c-wait)}

/* a company's picture */
.pic{position:relative;border-radius:50%;overflow:hidden;display:grid;place-items:center;color:var(--on-logo);background:var(--raised)}
.pic::after{content:"";position:absolute;inset:0;border-radius:50%;box-shadow:inset 0 0 0 1px var(--logo-line)}
.pic.mono{font:680 12.5px/1 var(--f-head);letter-spacing:.01em}.pic.mono.long{font-size:11px;letter-spacing:-.03em}.pic.sm.mono{font-size:7px}
.pic.glyph{color:var(--text2)}.pic.glyph svg{width:56%;height:56%}
.t0{background:var(--t0)}.t1{background:var(--t1)}.t2{background:var(--t2)}.t3{background:var(--t3)}.t4{background:var(--t4)}.t5{background:var(--t5)}.t6{background:var(--t6)}.t7{background:var(--t7)}.t8{background:var(--t8)}.t9{background:var(--t9)}
.pic .lgw{position:absolute;inset:0;display:grid;place-items:center;opacity:0;transition:opacity .26s var(--ease)}.pic .lgw.in{opacity:1}
.pic .lgw img{display:block}.pic.fit-cover .lgw img{width:100%;height:100%;object-fit:cover}.pic.fit-mark .lgw img{width:68%;height:68%;object-fit:contain}.pic.fit-word .lgw img{width:80%;height:56%;object-fit:contain}
.pic.bg-light .lgw{background:var(--logo-light)}.pic.bg-dark .lgw,.pic.bg-any .lgw{background:var(--logo-dark)}.pic.bg-self .lgw{background:var(--logo-self)}

/* buttons: red does something, the rest is a thin border */
.go,.signin button,.pair button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border:0;border-radius:10px;background:var(--red);color:var(--on-red);font-weight:680;font-size:14.5px;text-decoration:none;white-space:nowrap;font-variant-numeric:tabular-nums;transition:background .14s}
.go:hover,.signin button:hover,.pair button:hover{background:var(--red-hi)}.go:disabled{background:var(--red-off);color:var(--on-red-off);cursor:default}.busy .go{opacity:.6}
a.loadmore,.dates button,.btns button,.btns a,.pill,.acct button,.rm-yes{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 16px;border:0;border-radius:10px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line2);color:var(--text);font-weight:600;font-size:14.5px;text-decoration:none;white-space:nowrap;transition:box-shadow .14s}
a.loadmore:hover,.dates button:hover,.btns button:hover,.btns a:hover,.pill:hover,.acct button:hover,.rm-yes:hover{box-shadow:inset 0 0 0 1px var(--text2)}
.btns{display:flex;flex-wrap:wrap;gap:8px}.btns button.on{background:var(--sel);color:var(--on-sel);box-shadow:none}form.busy{opacity:.6}
.pager{display:grid;margin:14px 0 6px!important}a.loadmore[aria-busy=true]{opacity:.6;pointer-events:none}
.status{margin:6px 0 0;font-size:13.5px;color:var(--text2)}.status:empty{display:none}
.lnk{min-height:44px;padding:0 4px;border:0;background:none;font-size:13.5px;font-weight:600;color:var(--text2);text-decoration:underline;text-decoration-color:var(--under);text-underline-offset:3px}.lnk:hover{color:var(--text)}

/* fields */
input,select,textarea{color-scheme:dark}
input:not([type=checkbox],[type=radio],[type=file],[type=range]),select,textarea{min-height:44px;border:0;border-radius:9px;background:var(--field);box-shadow:inset 0 0 0 1px var(--line2);padding:8px 12px;font-size:16px;font-weight:400;color:var(--text);max-width:100%}
:is(input,select,textarea):focus{outline:none;box-shadow:inset 0 0 0 1.5px var(--text2)}input[type=checkbox]:focus-visible,input[type=file]:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
::placeholder{color:var(--text3);opacity:1}input[type=checkbox],input[type=radio]{accent-color:var(--red);box-shadow:none}
label{color:var(--text2);font-size:13.5px;font-weight:560}
.signin{display:grid;gap:10px;max-width:360px;margin:0 14px}.signin label{display:grid;gap:6px}.pair{margin:12px 14px}.col>form.rec{margin:8px 14px}
.code{font:600 28px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em}
.dates{display:flex;flex-wrap:wrap;gap:8px;align-items:end}.dates label{display:grid;gap:4px}.col>.dates,.col>form:not([class]){margin:8px 14px 12px}.dates :has(>input[type=search]){flex:1 1 100%}.dates input[type=search]{flex:1 1 100%;width:100%}

/* a form inside a card: one field under the other */
.card form:not(.gp,.rmf){display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin-top:10px}.card form:not(.gp,.rmf)>label{display:grid;gap:4px}.card form:not(.gp,.rmf)>.btns{flex:1 0 100%}.card form:not(.gp,.rmf)>.status{width:100%;margin:0}.card .top label{display:inline-flex;align-items:center;gap:7px;min-height:32px;margin-left:auto}.card .top input[type=checkbox]{width:20px;height:20px;margin:0}

/* chosen filters */
.range{margin:4px 14px 12px}.col>.presets{margin-top:4px;margin-bottom:12px}.presets{display:flex;flex-wrap:wrap;gap:2px 6px}
.presets a{position:relative;z-index:0;display:inline-flex;align-items:center;min-height:44px;padding:0 12px;font-size:14px;font-weight:560;color:var(--text2);text-decoration:none}
.presets a::before{content:"";position:absolute;z-index:-1;inset:5px 0;border-radius:9px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line2)}.presets a:hover::before{box-shadow:inset 0 0 0 1px var(--text2)}
.presets a[aria-current]{color:var(--on-sel);font-weight:640}.presets a[aria-current]::before{background:var(--sel);box-shadow:none}

/* the places: along the bottom on a phone, down the side on a laptop */
.tabs{position:fixed;z-index:8;left:0;right:0;bottom:0;height:var(--dock);padding-bottom:env(safe-area-inset-bottom,0px);display:grid;grid-template-columns:repeat(auto-fit,minmax(0,1fr));grid-auto-flow:column}
.tabs::before{content:"";position:absolute;inset:0;background:var(--bg);box-shadow:inset 0 1px 0 var(--line)}
.tabs>a,.tabs summary{position:relative;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;height:72px;padding-bottom:4px;font-size:12px;font-weight:560;color:var(--text3);text-decoration:none;touch-action:manipulation;transition:color .15s}
.tabs svg{width:22px;height:22px}.tabs>a:hover,.tabs>[aria-current],.tabs summary:hover,.tabs summary[aria-current],.tabs [open]>summary{color:var(--text)}
.tabs [aria-current] .ac{color:var(--tab)}
.tabs>a::after,.tabs summary::after{content:"";position:absolute;top:1px;left:50%;width:26px;height:2.5px;margin-left:-13px;background:linear-gradient(90deg,var(--red),var(--ember));opacity:0}
.tabs>[aria-current]::after,.tabs summary[aria-current]::after{opacity:1}
.toast{position:fixed;z-index:12;left:50%;bottom:calc(var(--dock) + 14px);width:max-content;max-width:calc(100vw - 32px);padding:12px 17px;border-radius:9px;background:var(--raised);box-shadow:0 0 0 1px var(--line2);font-weight:560;font-size:14px;line-height:1.35;opacity:0;transform:translate(-50%,8px);pointer-events:none;transition:.2s}
.toast.on{opacity:1;transform:translate(-50%,0)}

/* sign in, messages, errors: no places, no footer */
.bare main{max-width:560px;margin:0 auto;padding-top:10px}.bare .mhead{max-width:560px;margin:0 auto}.bare .brand b{grid-row:span 2;align-self:center}

@media (max-width:374px){h1{font-size:30px}}
@media (min-width:600px) and (max-width:1119px){main,.mhead{max-width:680px;margin:0 auto}h1{font-size:36px;line-height:42px}}
@media (min-width:1120px){
:root{--rail:200px;--gut:0px;--pad:22px;--dock:0px}
.app{padding-left:calc(var(--rail) + 24px)}.bare .app{padding-left:0}
.mhead{position:fixed;z-index:8;left:26px;top:24px;padding:0;min-height:0}.bare .mhead{position:relative;left:0;top:0;padding:40px 22px 14px}.brand{margin-left:0}.brand b{font-size:19px}.brand .eyebrow{margin-top:2px}.find{display:none}
main{display:grid;grid-template-columns:min(880px,66.5%) minmax(0,1fr);padding-bottom:32px}.bare main{display:block}
.phead{position:sticky;top:0;z-index:5;display:flex;align-items:center;min-height:68px;padding-left:22px}
.phead::before{content:"";position:absolute;inset:0;background:var(--bg);opacity:0}.stuck .phead::before{opacity:1;box-shadow:inset 0 -1px 0 var(--line)}.phead.plain{position:relative;padding-top:12px;padding-bottom:12px}.phead.plain::before{display:none}
h1,.phead.plain h1{position:relative;margin:0;padding:0;font-size:35px;line-height:42px}
.modes{position:relative;top:0;width:308px;height:48px;margin:0 0 0 auto;padding:0}.modes::before{display:none}.modes::after{inset:0}
h2{margin:24px 22px 10px;font-size:18px}.sub{margin-left:22px;margin-right:22px}:is(.col,.col>section:not(.panel))>:is(p,ul,ol,nav,table,h3,details:not([class]),details.ref,details.copies),.range,.signin,.pair,.col>form.rec,.col>.dates,.col>form:not([class]){margin-left:22px;margin-right:22px}
.card,.panel{margin-bottom:12px;padding:17px 22px}.dates :has(>input[type=search]),.dates input[type=search]{flex:1 1 260px}.card h3{font-size:19px}
.rail{display:block;position:sticky;top:0;align-self:start;justify-self:center;width:min(344px,100% - 28px);max-height:100vh;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;padding:6px 0 20px}.rail::-webkit-scrollbar{display:none}
.tabs{top:104px;bottom:auto;right:auto;left:26px;width:150px;height:auto;padding:0;display:block}.tabs::before{display:none}
.tabs>a{flex-direction:row;justify-content:flex-start;gap:12px;width:100%;height:44px;padding:0;font-size:15px;color:var(--text2)}.tabs svg{width:19px;height:19px}
.tabs>a::after{left:-26px;top:12px;width:3px;height:18px;margin:0;background:linear-gradient(var(--red),var(--ember))}
.toast{bottom:30px}
}
@media (min-width:1600px){:root{--rail:248px}.mhead{left:40px;top:34px}.tabs{left:40px;top:120px}.tabs>a::after{left:-40px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}}
`;
