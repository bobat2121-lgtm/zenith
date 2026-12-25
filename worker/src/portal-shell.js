// Portal (phase 3; Eclipse theme 2026-12-02): the page template, nav, CSS, the inline script, the security
// headers and the generic error page. The shell holds no data: views hand it a title and a body built with
// portal-html.js `html` (and, for the feed tabs, a header control and a right rail).
// Eclipse (owner: "Crisp, Contemporary, Commanding"): a navy-to-black backdrop with a faint corona, frosted cards,
// a side nav on laptop and a bottom tab bar on phone, a red action accent, gold for Lead. Dark look only. Fonts:
// Inter / Inter Tight self-hosted from /s/fonts/ (portal-icons.generated.js FONT_CSS, SIL OFL; FONT_CSS is empty until the files
// are committed), else the device's own copy, else the system UI face; no third-party font host is ever asked.
// Motion stops under prefers-reduced-motion.
import { html, raw, ZONES } from "./portal-html.js";
import { ICONS, FONT_CSS } from "./portal-icons.generated.js";
import { DIRECTION_POINTS } from "./lib.js";
// Icon links carry the file's hash (?v=), so a phone re-adding the home-screen shortcut fetches a changed icon
// instead of a copy cached under the same address (the files are served immutable for 7 days).
const ICON_180 = `/s/icon-180.png?v=${ICONS["icon-180.png"].sha8}`;
const ICON_32 = `/s/icon-32.png?v=${ICONS["icon-32.png"].sha8}`;
export const THEME_BG = "#05080F";

// [view key, label, href]. The three tabs lead (Coverage, Auxiliary, Search): the phone tab bar shows them
// and a "More" menu with the rest; the desktop side nav lists them first, then "More" and the rest.
export const NAV = [
  ["coverage", "Coverage", "/p/coverage"],
  ["aux", "Auxiliary", "/p/aux"],
  ["search", "Search", "/p/search"],
  ["today", "Today", "/p/today"],
  ["companies", "Companies", "/p/c"],
  ["competitors", "Competitors", "/p/competitors"],
  ["industry", "Industry", "/p/industry"],
  ["rare", "Rare finds", "/p/rare"],
  ["brief", "Brief", "/p/brief"],
  ["archive", "Archive", "/p/archive"],
];
export const TABS = ["coverage", "aux", "search"];
// Where the brand link, "/p" and a fresh sign-in land: the first tab.
export const HOME = "/p/coverage";

// font-src only once self-hosted fonts are committed (with none, the policy is the one before them).
export const fontSrc = (css) => (css ? " font-src 'self';" : "");
const FONT_SRC = fontSrc(FONT_CSS);
export const PORTAL_CSP = (nonce) => `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' data:;${FONT_SRC} connect-src 'self'; form-action 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'`;

// Headers on every /p response (HTML or JSON); the CSP only when there is a nonce.
export function portalHeaders(nonce, extra = {}) {
  return {
    ...(nonce ? { "content-security-policy": PORTAL_CSP(nonce) } : {}),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "x-robots-tag": "noindex, nofollow",
    "strict-transport-security": "max-age=31536000",
    ...extra,
  };
}

export function newNonce() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/[+/=]/g, "");
}

const STYLE = `${FONT_CSS}
:root{--bg0:#05080F;--bg1:#0A1424;--card:rgba(20,34,58,.62);--card-solid:#111D31;--card-hi:rgba(28,46,78,.72);
--line:rgba(150,180,235,.12);--line2:rgba(150,180,235,.20);--text:#EEF2F8;--text2:#B7C2D4;--text3:#8E9BB2;
--gold:#E8C77B;--gold-soft:rgba(232,199,123,.16);--gold-line:rgba(232,199,123,.62);--red:#FF453A;--red-fill:#E10600;--red-press:#C00500;
--c-lead:#E8C77B;--c-digest:#8FB8FF;--c-border:#A9B6CB;--c-reject:#8592A9;--c-data:#C2786F;--c-wait:#8E9BB2;
--ease:cubic-bezier(.2,.8,.2,1);--spring:cubic-bezier(.34,1.56,.64,1);--nav-w:236px;--rail-w:296px;
--f-ui:'Inter','Inter Variable',system-ui,-apple-system,'Segoe UI Variable Text','Segoe UI',Roboto,sans-serif;
--f-head:'Inter Tight','Inter','Inter Variable',system-ui,-apple-system,'Segoe UI Variable Display','Segoe UI',Roboto,sans-serif;
--acc:#FF7A70;--dots:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='5.5' cy='12' r='1.6'/%3E%3Ccircle cx='12' cy='12' r='1.6'/%3E%3Ccircle cx='18.5' cy='12' r='1.6'/%3E%3C/svg%3E");--fg:var(--text);--mut:var(--text3);color-scheme:dark}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;background:var(--bg0)}
html,body{margin:0;min-height:100%}
body{font-family:var(--f-ui);font-size:15px;line-height:1.45;color:var(--text);background-color:var(--bg0);
background-image:radial-gradient(1200px 620px at 72% -220px,rgba(46,78,130,.55),transparent 62%),radial-gradient(900px 700px at 10% 110%,rgba(21,42,74,.55),transparent 60%),linear-gradient(180deg,var(--bg1) 0%,var(--bg0) 70%);
background-attachment:fixed;-webkit-font-smoothing:antialiased;overflow-x:hidden;font-feature-settings:'cv11','ss01'}
a{color:#A9C8FF;text-underline-offset:3px}a:hover{color:var(--text)}
button{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--gold);outline-offset:2px;border-radius:8px}
.tnum,.n,.v,.nu-in,.kpi b{font-variant-numeric:tabular-nums}
.corona{position:fixed;top:-330px;right:-170px;width:600px;height:600px;pointer-events:none;z-index:0;opacity:.7;animation:rise 900ms var(--ease) 80ms both}
.corona .disc{position:absolute;inset:150px;border-radius:50%;background:radial-gradient(circle at 50% 40%,#060a14 0 60%,#03050A 100%);
box-shadow:0 0 0 1px rgba(232,199,123,.55),0 0 6px 1px rgba(232,199,123,.35),0 0 60px 18px rgba(170,195,240,.10),0 0 160px 60px rgba(120,150,210,.08)}
.corona::before{content:"";position:absolute;inset:60px;border-radius:50%;background:radial-gradient(circle,transparent 47%,rgba(200,215,245,.10) 51%,rgba(140,170,230,.05) 60%,transparent 72%)}
@keyframes rise{from{opacity:0}to{opacity:.7}}
.app{position:relative;z-index:1;display:grid;grid-template-columns:var(--nav-w) minmax(0,1fr);min-height:100vh}
.sidecol{position:sticky;top:0;height:100vh;overflow-y:auto;padding:22px 16px;border-right:1px solid var(--line);background:linear-gradient(180deg,rgba(10,20,36,.72),rgba(5,8,15,.6));backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px)}
.brand{display:flex;align-items:center;gap:11px;padding:4px 10px 22px;color:var(--text);text-decoration:none}
.mark{width:26px;height:26px;border-radius:50%;background:#03050A;flex:none;box-shadow:0 0 0 1px rgba(232,199,123,.8),0 0 8px 1px rgba(232,199,123,.35),0 0 18px 4px rgba(160,190,240,.16)}
.brand b{font-family:var(--f-head);font-weight:600;letter-spacing:.32em;font-size:13px;text-transform:uppercase}
.side{display:flex;flex-direction:column;gap:2px}
.side a{position:relative;display:flex;align-items:center;gap:12px;min-height:40px;padding:0 12px;border-radius:10px;color:var(--text2);text-decoration:none;font-weight:500;font-size:14.5px;border:1px solid transparent;transition:color 160ms,background 160ms}
.side a:hover{color:var(--text);background:rgba(255,255,255,.04)}
.side a[aria-current]{color:var(--text);background:linear-gradient(90deg,rgba(255,69,58,.14),rgba(255,69,58,.02) 70%);border-color:rgba(255,69,58,.18)}
.side a[aria-current]::before{content:"";position:absolute;left:-1px;top:10px;bottom:10px;width:3px;border-radius:3px;background:var(--red)}
.side svg{width:18px;height:18px;flex:none}
.more-h{margin:18px 12px 8px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--text3);font-weight:600}
.more-h~a{min-height:34px;font-size:13.5px;color:var(--text3)}
.side .brand{min-height:0;border:0;background:none;padding:4px 10px 22px}.side .brand::before{display:none}
main{display:grid;grid-template-columns:minmax(0,1fr);gap:36px;padding:30px 40px 40px;max-width:1160px;min-width:0}
main.has-rail{grid-template-columns:minmax(0,1fr) var(--rail-w)}
.col{min-width:0;max-width:760px}
.mhead{display:none}
.phead{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:18px;flex-wrap:wrap}
.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--text3);font-weight:600}
h1{font-family:var(--f-head);font-weight:700;font-size:32px;line-height:1.1;letter-spacing:-.02em;margin:6px 0 0;overflow-wrap:anywhere}
h2{display:flex;align-items:center;gap:12px;margin:26px 2px 12px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;color:var(--text3)}
h2::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,var(--line2),transparent)}
h2 a{color:var(--text2)}
.group{display:flex;align-items:center;gap:12px;margin:22px 2px 12px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;color:var(--text3)}
.group::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,var(--line2),transparent)}
.group b{color:var(--text2);font-weight:600}.group .sw{width:8px;height:8px;border-radius:50%;background:var(--zc,var(--c-digest))}
.modes{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;padding:4px;border-radius:999px;background:rgba(255,255,255,.05);border:1px solid var(--line);margin:0}
.modes a{display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:0 18px;border-radius:999px;font-weight:600;font-size:13.5px;color:var(--text2);text-decoration:none;transition:color 200ms,background 200ms}
.modes a[aria-current]{color:#fff;background:var(--red-fill);box-shadow:0 4px 14px rgba(225,6,0,.35),inset 0 1px 0 rgba(255,255,255,.18)}
.line-note,.feedcap{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:13px;color:var(--text3);margin:0 0 16px;max-width:760px}
.chip{display:inline-flex;align-items:center;gap:7px;min-height:26px;padding:0 10px;border-radius:999px;border:1px solid var(--line2);color:var(--text2);font-weight:600;font-size:12.5px}
.chip i{width:8px;height:8px;border-radius:50%;background:var(--c-digest);box-shadow:0 0 8px rgba(143,184,255,.6)}
.meta{margin:4px 0;color:var(--text3);font-size:12.5px;overflow-wrap:anywhere}.empty{color:var(--text2)}
.why{margin:4px 0;overflow-wrap:anywhere}.hook{margin:4px 0;color:var(--text3);font-style:italic}
.card{position:relative;margin:0 0 12px;padding:14px 16px;border-radius:18px;background:var(--card);border:1px solid var(--line);max-width:760px;
backdrop-filter:blur(16px) saturate(130%);-webkit-backdrop-filter:blur(16px) saturate(130%);box-shadow:0 1px 0 rgba(255,255,255,.04) inset,0 10px 30px -12px rgba(0,0,0,.55);transition:border-color 220ms,box-shadow 220ms}
.card:hover{border-color:var(--line2)}
.card .top{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0;font-size:13px}
.card .top .tk{font-weight:700;color:var(--text);text-decoration:none}
.card .top .score{background:rgba(255,255,255,.08);color:var(--text);border-radius:6px;padding:0 7px;font-weight:700}
.band,.ev{color:var(--text3)}.badge{border:1px solid var(--line2);border-radius:999px;padding:0 8px;color:var(--text2);font-size:12px}
.card h3{font-size:15.5px;margin:6px 0;overflow-wrap:anywhere;font-family:var(--f-head);font-weight:600}.card h3 a{color:var(--text);text-decoration:none}.card h3 a:hover{text-decoration:underline}
.ic{display:grid;grid-template-columns:60px minmax(0,1fr) auto;column-gap:14px;row-gap:6px}
.card:has(>.ic){padding:16px 18px 14px;animation:enter 280ms var(--ease) both}
@keyframes enter{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.card:has(>.ic.lead){border-color:var(--gold-line);box-shadow:0 0 0 1px rgba(232,199,123,.18) inset,0 0 28px -8px rgba(232,199,123,.35),0 10px 30px -12px rgba(0,0,0,.55)}
.card:has(>.ic.lead)::before{content:"";position:absolute;left:18px;right:18px;top:-1px;height:1px;background:linear-gradient(90deg,transparent,var(--gold),transparent)}
.card:has(>.ic.open){background:var(--card-hi);border-color:var(--line2)}
.card.pulse{animation:pulse 620ms var(--ease)}
@keyframes pulse{0%{box-shadow:0 0 0 0 var(--pc,rgba(232,199,123,.6))}70%{box-shadow:0 0 0 10px transparent}100%{box-shadow:0 0 0 0 transparent}}
.z-lead{--zc:var(--c-lead);--pc:rgba(232,199,123,.6)}.z-digest{--zc:var(--c-digest);--pc:rgba(143,184,255,.6)}.z-borderline{--zc:var(--c-border);--pc:rgba(169,182,203,.6)}
.z-reject{--zc:var(--c-reject);--pc:rgba(133,146,169,.6)}.z-data{--zc:var(--c-data);--pc:rgba(194,120,111,.6)}.z-waiting,.z-duplicate,.z-covered{--zc:var(--c-wait);--pc:rgba(142,155,178,.5)}
.av{position:relative;width:60px;height:60px;grid-row:1/span 2;align-self:start}
.av svg.dial{position:absolute;inset:0;transform:rotate(-90deg)}
.dial .trk{stroke:rgba(255,255,255,.08)}.dial .arc{stroke:var(--zc);animation:draw 600ms var(--ease) 80ms both}
@keyframes draw{from{stroke-dashoffset:169.65}}
.dial .you{stroke:var(--gold);opacity:0;transition:opacity 200ms}.ic.graded .dial .you{opacity:1}
.pic{position:relative;border-radius:50%;overflow:hidden;display:grid;place-items:center;box-shadow:0 0 0 1px rgba(255,255,255,.10);color:#fff}
.av>.pic{position:absolute;inset:7px}
.pic.mono{font-family:var(--f-head);font-weight:700;font-size:15px;letter-spacing:.02em}.pic.mono.long{font-size:12px;letter-spacing:0}
.pic.glyph{background:radial-gradient(circle at 30% 25%,#1E365E,#0B1628);color:var(--gold)}.pic.glyph svg{width:22px;height:22px}
.t0{background:#1F4F8F}.t1{background:#6B2E7A}.t2{background:#8A3B1E}.t3{background:#1E6B5C}.t4{background:#5A4A9E}.t5{background:#9A2F45}.t6{background:#2F5E8A}.t7{background:#6A5212}.t8{background:#3B6B1F}.t9{background:#4A4F63}
.pic .lgw{position:absolute;inset:0;display:grid;place-items:center;opacity:0;transition:opacity 260ms var(--ease)}.pic .lgw.in{opacity:1}
.pic .lgw img{display:block}.pic.fit-cover .lgw img{width:100%;height:100%;object-fit:cover}.pic.fit-mark .lgw img{width:68%;height:68%;object-fit:contain}.pic.fit-word .lgw img{width:80%;height:56%;object-fit:contain}
.pic.bg-light .lgw{background:#F4F6FA}.pic.bg-dark .lgw{background:#0C1628}.pic.bg-any .lgw{background:linear-gradient(160deg,#1B2C4B,#0E1A2F)}.pic.bg-self .lgw{background:#fff}
.av .co{position:absolute;right:-1px;bottom:-1px;width:24px;height:24px;border-radius:50%;box-shadow:0 0 0 2px var(--card-solid)}
.av .co .pic{position:absolute;inset:0}.pic.sm.mono{font-size:8px;letter-spacing:0}
.who{min-width:0;align-self:center}
.name{display:flex;align-items:center;gap:8px;min-width:0}
.name b{font-weight:600;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tick,.name .tk{flex:none;font-size:11.5px;font-weight:600;letter-spacing:.04em;padding:2px 7px;border-radius:6px;color:var(--text2);background:rgba(255,255,255,.06);border:1px solid var(--line);text-decoration:none}
a.tick:hover,a.tk:hover{color:var(--text);border-color:var(--line2)}
.src{font-size:12.5px;color:var(--text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.ic .score{align-self:center;text-align:right;min-width:52px;background:none;padding:0}
.ic .score .n{display:block;font-family:var(--f-head);font-weight:700;font-size:28px;line-height:1;letter-spacing:-.02em;color:var(--zc)}
.ic .score .b{display:block;margin-top:4px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;color:var(--text3)}
.ic .score .you{display:none;margin-top:5px;font-size:11.5px;font-weight:600;color:var(--gold);white-space:nowrap}
.ic.graded .score .you{display:block}.ic.graded .score .b{display:none}
.ic .hl{grid-column:2/-1;margin:6px 0 0;font-family:var(--f-head);font-weight:600;font-size:18px;line-height:1.32;letter-spacing:-.008em}
.ic .hl a{color:var(--text)}
.ic .why{grid-column:2/-1;margin:0;font-size:14px;line-height:1.5;color:var(--text2)}
.foot{grid-column:2/-1;display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:6px;min-width:0}
.tag{font-size:12px;font-weight:500;color:var(--text2);min-height:24px;display:inline-flex;align-items:center;padding:0 9px;border-radius:999px;background:rgba(255,255,255,.05);border:1px solid var(--line);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.foot .badge{font-size:12px;font-weight:500;color:var(--text2);min-height:24px;display:inline-flex;align-items:center;padding:0 9px;border-radius:999px;background:rgba(255,255,255,.05);border:1px solid var(--line);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tag.when{color:var(--gold);border-color:rgba(232,199,123,.35);background:var(--gold-soft)}.tag.q{color:var(--text3);border-style:dashed}
.gbtn{margin-left:auto;display:inline-flex;align-items:center;gap:7px;min-height:34px;padding:0 13px;border-radius:999px;font-size:13px;font-weight:600;color:var(--text);border:1px solid var(--line2);background:rgba(255,255,255,.04);cursor:pointer;transition:background 160ms,border-color 160ms,transform 120ms var(--ease);white-space:nowrap}
.gbtn:hover{background:rgba(255,255,255,.08)}.gbtn svg{width:15px;height:15px}.gbtn:active,.go:active,.step button:active{transform:scale(.96)}
.ic.open .gbtn{border-color:rgba(255,69,58,.45);color:#fff}
.ic .status{grid-column:2/-1;margin:2px 0 0;font-size:12px;color:var(--text3)}.ic .status:empty{display:none}
.gp{grid-column:1/-1;margin:12px 0 0}
.js .gp{display:grid;grid-template-rows:0fr;margin:0;transition:grid-template-rows 260ms var(--ease)}
.js .ic.open .gp{grid-template-rows:1fr}
.js .gp>.gpi{overflow:hidden;min-height:0;padding:0;border-width:0;background:transparent;margin:0}
.js .ic.open .gp>.gpi{margin-top:12px;padding:16px 16px 14px;border-width:1px;background:rgba(4,8,16,.45)}
.gpi{padding:16px 16px 14px;border-radius:14px;background:rgba(4,8,16,.45);border:1px solid var(--line)}
.ro{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-height:44px}
.ro .v{font-family:var(--f-head);font-weight:700;font-size:36px;line-height:1;letter-spacing:-.03em;min-width:56px;color:var(--zc,var(--text))}
.zone{display:inline-flex;align-items:center;min-height:26px;padding:0 11px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;border:1px solid currentColor;color:var(--zc,var(--text2))}
.zone.pop{animation:pop 220ms var(--spring)}@keyframes pop{0%{transform:scale(.82)}100%{transform:scale(1)}}
.delta{margin-left:auto;font-size:13px;font-weight:600;color:var(--text2);padding:4px 10px;border-radius:8px;background:rgba(255,255,255,.05);white-space:nowrap}
.delta.up{color:#7FE0A6}.delta.dn{color:#FFB0A8}
.mean{margin:8px 0 0;font-size:13.5px;color:var(--text2);min-height:20px}.mean b{color:var(--text);font-weight:600}
.gdir{margin:2px 0 0;font-size:12.5px;color:var(--text3)}
.sl{position:relative;margin:14px 4px 2px}.sl input[type=number]{width:6em;min-height:44px;padding:6px 10px;border-radius:10px;border:1px solid var(--line2);background:rgba(0,0,0,.25);color:var(--text);font-size:16px}
.sl.on{height:66px;touch-action:none}
.sl .zn{position:absolute;top:0;height:14px;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--text3);font-weight:600;text-align:center;white-space:nowrap;overflow:hidden}
.sl .zn.lead{color:var(--gold)}
.sl .trk{position:absolute;left:0;right:0;top:30px;height:6px;border-radius:6px;overflow:hidden;background:rgba(255,255,255,.06)}
.sl .zs{position:absolute;top:0;bottom:0;opacity:.22}.sl .zs.lead{background:var(--c-lead)}.sl .zs.digest{background:var(--c-digest)}.sl .zs.borderline{background:var(--c-border)}.sl .zs.reject{background:var(--c-reject)}.sl .zs.data{background:var(--c-data)}
.sl .dl{position:absolute;top:28px;height:10px;border-radius:6px;background:var(--zc);opacity:.9;transition:left 90ms,width 90ms}
.sl .tk{position:absolute;top:24px;width:1px;height:18px;margin-left:-.5px;background:rgba(255,255,255,.16)}
.sl .tk.mj{top:19px;height:28px;width:2px;margin-left:-1px;background:rgba(255,255,255,.42);border-radius:2px}
.sl .tk.flash{animation:flash 260ms var(--ease)}@keyframes flash{0%{background:#fff;box-shadow:0 0 10px #fff}100%{}}
.sl .num{position:absolute;top:50px;transform:translateX(-50%);font-size:11px;color:var(--text3);font-weight:500}
.sl .cm{position:absolute;top:28px;width:10px;height:10px;margin-left:-5px;border-radius:50%;background:var(--bg0);border:2px solid #fff;pointer-events:none}
.sl .cl{position:absolute;top:50px;transform:translateX(-50%);font-size:10.5px;font-weight:700;color:var(--text);white-space:nowrap}
.sl .th{position:absolute;top:33px;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;background:#fff;pointer-events:none;box-shadow:0 0 0 4px rgba(255,255,255,.12),0 4px 12px rgba(0,0,0,.5);transition:transform 140ms var(--ease),box-shadow 140ms}
.sl.on:focus-within .th{box-shadow:0 0 0 3px var(--gold),0 4px 12px rgba(0,0,0,.5)}
.sl.drag .th{transform:scale(1.15)}
.sl.on input[type=range]{position:absolute;left:-14px;right:-14px;top:8px;width:calc(100% + 28px);height:52px;margin:0;opacity:0;cursor:pointer;touch-action:none}
.note{margin-top:12px}
.note textarea{display:block;width:100%;min-height:42px;height:42px;max-height:180px;overflow-y:hidden;resize:none;line-height:20px;padding:10px 12px;border-radius:10px;border:1px solid var(--line2);background:rgba(0,0,0,.25);color:var(--text);font:inherit;font-size:14px;transition:border-color 140ms}
.note textarea:focus{border-color:rgba(232,199,123,.5)}.note textarea::placeholder{color:var(--text3)}
.act{display:flex;align-items:center;gap:10px;margin-top:10px;flex-wrap:wrap}
.step{display:inline-flex;border:1px solid var(--line2);border-radius:12px;overflow:hidden}
.step button{width:44px;height:40px;font-size:20px;line-height:1;color:var(--text);background:none;border:0;cursor:pointer;transition:background 140ms}
.step button:hover{background:rgba(255,255,255,.06)}.step button+button{border-left:1px solid var(--line2)}
.lnk{font-size:13px;font-weight:600;color:var(--text2);padding:8px 4px;background:none;border:0;cursor:pointer;text-decoration:underline;text-decoration-color:rgba(183,194,212,.35);text-underline-offset:3px}
.go{margin-left:auto;min-height:44px;padding:0 22px;border-radius:12px;background:var(--red-fill);color:#fff;font-weight:700;font-size:14.5px;border:0;cursor:pointer;box-shadow:0 6px 18px -6px rgba(225,6,0,.6),inset 0 1px 0 rgba(255,255,255,.2);transition:background 140ms,transform 120ms var(--ease)}
.go:hover{background:#F00A00}.go:active{background:var(--red-press)}.busy .go{opacity:.6}
.dups{max-width:760px;margin:8px 0 12px;font-size:13px;color:var(--text3)}.dups summary{min-height:44px;display:flex;align-items:center;cursor:pointer;font-weight:600;color:var(--text2)}
.dups ul{margin:0;padding-left:18px;overflow-wrap:anywhere}.dups li{padding:2px 0}.dups li a{display:inline-block;padding:7px 0}
a.loadmore,.pair button,.dates button,.signin button,footer button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border:1px solid var(--line2);border-radius:999px;text-decoration:none;color:var(--text);background:rgba(255,255,255,.04);font:inherit;font-weight:600;cursor:pointer}
.app>footer{grid-column:2;padding:0 40px 40px;max-width:840px;color:var(--text3);font-size:13px}footer form{display:inline}footer button{min-height:36px;padding:0 12px;font-size:12.5px}
.range{margin:8px 0 12px}.presets{display:flex;flex-wrap:wrap;gap:4px 8px}
.presets a{display:inline-flex;align-items:center;min-height:36px;padding:0 12px;border-radius:999px;color:var(--text2);text-decoration:none;border:1px solid var(--line)}
.presets a[aria-current]{color:#fff;background:var(--red-fill);border-color:var(--red-fill)}
.range summary{min-height:44px;display:flex;align-items:center;color:var(--text3);cursor:pointer}
.dates{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
input,select,textarea{color-scheme:dark}
select{min-height:44px;font:inherit;font-size:15px;padding:6px 10px;border-radius:10px;border:1px solid var(--line2);background:rgba(0,0,0,.25);color:var(--text)}
mark{background:var(--gold-soft);color:var(--gold);border-radius:3px;padding:0 2px}
button[type=submit]:not(.go):not(.nodefault){cursor:pointer}
.dates input,.signin input,input[type=search],input[type=text]{min-height:44px;font-size:16px;padding:6px 12px;border-radius:10px;border:1px solid var(--line2);background:rgba(0,0,0,.25);color:var(--text)}
.signin{display:grid;gap:10px;max-width:360px}.signin label{display:grid;gap:4px}
.code{font:600 28px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em}
ul.names{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:6px 14px}ul.names a{display:inline-flex;min-height:44px;align-items:center}
ul.coming{padding-left:18px;color:var(--text2)}ul.coming .when{color:var(--gold);font-weight:600}
.btns{display:flex;flex-wrap:wrap;gap:6px}.btns button{min-height:40px;padding:0 16px;border-radius:999px;border:1px solid var(--line2);background:rgba(255,255,255,.04);color:var(--text);font-weight:600;cursor:pointer}
.btns button.on{border-color:var(--red);color:#fff}form.busy{opacity:.6}.status{margin:6px 0 0;font-size:12px;color:var(--text3)}
table{border-collapse:collapse;max-width:100%}td,th{padding:4px 8px;border-bottom:1px solid var(--line);text-align:left}
.rail{position:sticky;top:0;align-self:start;display:flex;flex-direction:column;gap:14px;padding:92px 2px 30px;max-height:100vh;overflow-y:auto;scrollbar-width:none}
.rail::-webkit-scrollbar{display:none}
.panel{padding:16px 16px 14px;border-radius:16px;background:rgba(17,29,49,.55);border:1px solid var(--line);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
.panel h3{margin:0 0 12px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--text3);font-weight:600}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.kpi{padding:10px;border-radius:12px;background:rgba(255,255,255,.04)}
.kpi b{display:block;font-family:var(--f-head);font-size:22px;font-weight:700;line-height:1;color:var(--zc)}.kpi span{font-size:11.5px;color:var(--text3);font-weight:500}
.nu{padding:16px 0 10px}.nu-hd{display:flex;align-items:center;gap:8px;padding:0 16px;margin-bottom:4px}.panel .nu-hd h3{margin:0}
.nu-ct{margin-left:auto;min-width:26px;height:22px;padding:0 8px;border-radius:999px;display:inline-grid;place-items:center;font-size:12px;font-weight:700;color:var(--text);background:rgba(255,255,255,.07);border:1px solid var(--line2)}
.nu-body{position:relative;margin:0;padding:0}
.nu.all .nu-body{max-height:min(560px,calc(100vh - 300px));overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(150,180,235,.25) transparent}
.nu-day{position:sticky;top:0;z-index:2;display:flex;align-items:baseline;gap:8px;padding:11px 16px 5px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;color:var(--text2);background:rgba(15,25,43,.97)}
.nu-day em{font-style:normal;font-weight:500;letter-spacing:.02em;text-transform:none;color:var(--text3)}
.js .nu .x{display:none}.js .nu.all .nu-day.x{display:flex}.js .nu.all .nu-row.x{display:grid}
.nu-row{position:relative;display:grid;grid-template-columns:32px minmax(0,1fr) auto;column-gap:10px;row-gap:3px;padding:8px 16px 10px;color:inherit;text-decoration:none}
a.nu-row:hover{background:rgba(255,255,255,.03)}
.nu-row.hot{background:linear-gradient(90deg,rgba(232,199,123,.08),rgba(232,199,123,0) 75%)}
.nu-row.hot::before{content:"";position:absolute;left:6px;top:11px;bottom:11px;width:2px;border-radius:2px;background:var(--gold);box-shadow:0 0 8px rgba(232,199,123,.55)}
.nu-row.flash{animation:pulse 620ms var(--ease)}
.nu-av{position:relative;width:32px;height:32px;grid-row:1/span 3;align-self:start;margin-top:1px}
.nu-av .pic{position:absolute;inset:0}.nu-av .pic.mono{font-size:10px;letter-spacing:0}.nu-av .pic.glyph svg{width:16px;height:16px}
.nu-row.hot .nu-av .pic,.ec.hot .nu-av .pic{box-shadow:0 0 0 1.5px var(--gold-line),0 0 10px -2px rgba(232,199,123,.5)}
.nu-who{display:flex;align-items:center;gap:6px;min-width:0}.nu-who b{font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nu-who .tick,.ec .tick{font-size:10.5px;padding:1px 5px;border-radius:5px}
.nu-in{align-self:center;font-size:12px;font-weight:600;color:var(--text3);white-space:nowrap}.nu-in.g{color:var(--gold)}
.nu-t{grid-column:2/-1;font-size:13px;line-height:1.35;color:var(--text2);overflow-wrap:anywhere}
.nu-m{grid-column:2/-1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:3px;font-size:12px;color:var(--text3);min-width:0}
.ev2{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:6px;font-size:11px;font-weight:600;letter-spacing:.02em;white-space:nowrap;border:1px solid}
.ev2.t-gold{color:var(--gold);background:var(--gold-soft);border-color:rgba(232,199,123,.45)}.ev2.t-blue{color:#A9C8FF;background:rgba(143,184,255,.10);border-color:rgba(143,184,255,.26)}
.ev2.t-grey{color:var(--text2);background:rgba(255,255,255,.05);border-color:var(--line2)}.ev2.t-quiet{color:var(--text3);background:transparent;border-color:rgba(150,180,235,.22);border-style:dashed}
.nu-note{display:flex;align-items:flex-start;gap:8px;padding:10px 16px 2px;font-size:12px;line-height:1.45;color:var(--text3)}.nu-note svg{flex:none;width:14px;height:14px;margin-top:1px}
.nu-empty{padding:10px 16px 2px;font-size:13.5px;color:var(--text2)}
.nu-foot{display:flex;padding:10px 16px 2px;margin-top:6px;border-top:1px solid var(--line)}
.nu-more,.see{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 13px;border-radius:999px;font-size:12.5px;font-weight:600;color:var(--text);border:1px solid var(--line2);background:rgba(255,255,255,.04);cursor:pointer;text-decoration:none}
.nu-more svg,.see svg{width:13px;height:13px;transition:transform 220ms var(--ease)}.nu.all .nu-more svg{transform:rotate(180deg)}
.nus{display:none}.nus-hd{display:flex;align-items:center;gap:8px;margin:0 2px 10px}
.nus-hd h3{margin:0;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--text3);font-weight:600}.nus-hd .nu-ct{margin-left:0}.see{margin-left:auto}
.strip{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding:0 14px;padding:2px 14px 8px;margin:0 -14px;scrollbar-width:none;overscroll-behavior-x:contain}
.strip::-webkit-scrollbar{display:none}
.ec{position:relative;flex:none;width:252px;scroll-snap-align:start;display:grid;grid-template-columns:46px minmax(0,1fr);column-gap:12px;text-align:left;padding:12px;border-radius:16px;background:var(--card);border:1px solid var(--line);color:inherit;text-decoration:none;
backdrop-filter:blur(16px) saturate(130%);-webkit-backdrop-filter:blur(16px) saturate(130%);box-shadow:0 1px 0 rgba(255,255,255,.04) inset,0 8px 24px -12px rgba(0,0,0,.55)}
.ec.hot{border-color:var(--gold-line);box-shadow:0 0 0 1px rgba(232,199,123,.14) inset,0 0 24px -10px rgba(232,199,123,.45),0 8px 24px -12px rgba(0,0,0,.55)}
.db{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;border-radius:12px;padding:6px 0;background:rgba(255,255,255,.05);border:1px solid var(--line)}
.db .m{font-size:10.5px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;color:var(--text3)}
.db .d{font-family:var(--f-head);font-size:22px;font-weight:700;line-height:1.05;letter-spacing:-.02em}.db .d.sm{font-size:15px;line-height:1.4}.d.sm.xs{font-size:12.5px;line-height:1.65;letter-spacing:-.01em}
.db .w{font-size:11px;font-weight:600;color:var(--text3)}.db .w.now{color:var(--text)}
.ec.hot .db{background:var(--gold-soft);border-color:rgba(232,199,123,.35)}.ec.hot .db .d{color:var(--gold)}
.ec-b{min-width:0;display:flex;flex-direction:column}.ec-who{display:flex;align-items:center;gap:7px;min-width:0}
.ec-who .nu-av{width:22px;height:22px;margin:0;flex:none}.ec-who .nu-av .pic.mono{font-size:7.5px}.ec-who b{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ec-t{font-size:13px;line-height:1.35;color:var(--text2);margin:6px 0 8px;min-height:35px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ec-m{display:flex;align-items:center;gap:8px;margin-top:auto}.ec-m .nu-in{margin-left:auto}
.ec.more{width:120px;grid-template-columns:1fr;place-items:center;align-content:center;gap:6px;font-size:13.5px;font-weight:600}.ec.more svg{width:20px;height:20px;color:var(--gold)}
.nus-empty{font-size:13.5px;color:var(--text2);padding:4px 2px 10px}
.sheet-bd{position:fixed;inset:0;z-index:40;background:rgba(2,4,9,.62);opacity:0;pointer-events:none;transition:opacity 220ms var(--ease)}.sheet-bd.on{opacity:1;pointer-events:auto}
.sheet{position:fixed;left:0;right:0;bottom:0;z-index:41;height:calc(100% - 28px);max-width:640px;margin:0 auto;display:flex;flex-direction:column;border-radius:22px 22px 0 0;background:#0E182A;border:1px solid var(--line2);border-bottom:0;box-shadow:0 -20px 50px -10px rgba(0,0,0,.7);
transform:translateY(102%);visibility:hidden;transition:transform 220ms var(--ease),visibility 0s linear 220ms}
.sheet.on,.sheet:target{transform:none;visibility:visible;transition:transform 220ms var(--ease),visibility 0s}
.sheet-open .tabs,body:has(.sheet:target) .tabs{display:none}
.sheet .grab{flex:none;width:38px;height:5px;border-radius:3px;background:rgba(255,255,255,.22);margin:8px auto 2px}
.sheet-hd{flex:none;display:flex;align-items:center;gap:10px;padding:6px 16px 12px;border-bottom:1px solid var(--line)}
.sheet-hd h2{margin:0;font-family:var(--f-head);font-size:20px;letter-spacing:-.01em;text-transform:none;color:var(--text);font-weight:700}.sheet-hd h2::after{display:none}
.sheet-hd .sub{display:block;font-size:12.5px;color:var(--text3);font-weight:500;margin-top:1px}
.sheet-hd .x{margin-left:auto;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;border:1px solid var(--line2);background:rgba(255,255,255,.04);color:var(--text);cursor:pointer}.sheet-hd .x svg{width:16px;height:16px}
.sheet .nu-body{flex:1;overflow-y:auto;overscroll-behavior:contain;padding-bottom:calc(24px + env(safe-area-inset-bottom))}.sheet .nu-day{background:#0E182A}.sheet:focus{outline:none}.sheet .nu-row{padding:10px 18px 12px}
.toast{position:fixed;left:50%;bottom:28px;z-index:30;display:flex;align-items:center;gap:12px;padding:12px 16px;border-radius:14px;background:rgba(22,36,62,.94);border:1px solid var(--line2);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);
box-shadow:0 16px 40px -10px rgba(0,0,0,.7);font-size:14px;transform:translate(-50%,24px);opacity:0;pointer-events:none;transition:transform 240ms var(--ease),opacity 200ms;max-width:calc(100vw - 32px)}
.toast.on{transform:translate(-50%,0);opacity:1}
.toast .ok{width:20px;height:20px;border-radius:50%;background:var(--gold);color:#111;display:grid;place-items:center;flex:none}.toast .ok svg{width:12px;height:12px}
.tabs{display:none}
.tabs>a,.side>a{touch-action:manipulation}a.loadmore[aria-busy=true]{opacity:.6;pointer-events:none}
.bare .app{grid-template-columns:minmax(0,1fr)}.bare main{margin:0 auto;padding-top:48px;max-width:560px}
@media (max-width:1240px){main.has-rail{grid-template-columns:minmax(0,1fr)}.rail{display:none}.nus{display:block;margin:2px 0 6px}}
@media (max-width:899px){
.app{grid-template-columns:minmax(0,1fr)}.sidecol{display:none}.corona{top:-380px;right:-330px}
main{padding:0 16px 24px}.bare main{padding:24px 16px}.app>footer{grid-column:1;padding:8px 18px 110px}
.mhead{display:flex;align-items:center;gap:10px;padding:16px 18px 4px}.mhead .brand{padding:0}.mhead .mark{width:22px;height:22px}.mhead .brand b{letter-spacing:.3em;font-size:12px;color:var(--text2)}
.mhead .sbtn{margin-left:auto;width:40px;height:40px;display:grid;place-items:center;border-radius:50%;border:1px solid var(--line);color:var(--text)}.mhead .sbtn svg{width:18px;height:18px}
.phead{flex-direction:column;align-items:stretch;gap:14px;margin-bottom:12px}h1{font-size:28px}
.phead .modes{display:grid;width:100%}
.ic{grid-template-columns:52px minmax(0,1fr) auto;column-gap:12px}.card:has(>.ic){padding:14px 14px 12px;border-radius:16px}
.av{width:52px;height:52px}.av>.pic{inset:6px}.ic .score .n{font-size:24px}
.ic .hl,.ic .why,.foot,.ic .status{grid-column:1/-1}.ic .hl{font-size:16.5px;margin-top:8px}.ic .why{font-size:13.5px}
.gpi,.js .ic.open .gp>.gpi{padding:14px 12px 12px}.ro .v{font-size:32px}.delta{margin-left:0}
.sl .zn.sm,.sl .num.near{visibility:hidden}.act{flex-wrap:nowrap}.go{flex:1;margin-left:4px;padding:0 14px;white-space:nowrap}.act .lnk.rs{display:none}
.toast{bottom:92px}
.tabs{display:grid;grid-template-columns:repeat(4,1fr);position:fixed;left:0;right:0;bottom:0;z-index:20;min-height:72px;padding-bottom:env(safe-area-inset-bottom);background:rgba(7,12,22,.82);border-top:1px solid var(--line);backdrop-filter:blur(20px) saturate(140%);-webkit-backdrop-filter:blur(20px) saturate(140%)}
.tabs>a,.tabs summary{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:72px;color:var(--text3);text-decoration:none;font-size:11px;font-weight:600;list-style:none;cursor:pointer}
.tabs summary::-webkit-details-marker{display:none}
.tabs summary::before{content:"";width:22px;height:22px;background:currentColor;-webkit-mask:var(--dots) center/22px no-repeat;mask:var(--dots) center/22px no-repeat}
.tabs>[aria-current],.tabs summary[aria-current]{color:var(--text)}.tabs>[aria-current]::after,.tabs summary[aria-current]::after{content:"";position:absolute;top:0;left:50%;width:34px;height:2px;margin-left:-17px;border-radius:2px;background:var(--red);box-shadow:0 0 10px rgba(255,69,58,.8)}
.tabs svg{width:22px;height:22px}.tabs details{position:relative}
.tabs details[open] .more{position:absolute;bottom:76px;right:8px;min-width:200px;padding:6px;border-radius:14px;background:#0E182A;border:1px solid var(--line2);box-shadow:0 -10px 40px -10px rgba(0,0,0,.7);display:flex;flex-direction:column}
.tabs .more a{display:flex;align-items:center;min-height:44px;padding:0 12px;border-radius:10px;color:var(--text2);text-decoration:none;font-size:14px}
.tabs .more a[aria-current]{color:var(--text);background:rgba(255,69,58,.12)}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;

// Earnings summaries (EARNINGS not off): the earnings card, band, list and event page. Emitted after STYLE in the same
// style element, only while EARNINGS is not off, so an off page keeps its bytes. Every selector carries an "earn-"
// class; the shell tokens only (dark look); the reduced-motion rule above covers it (its !important).
export const EARN_STYLE = `.earn-card{padding:16px 18px 14px;animation:enter 280ms var(--ease) both}
.earn-card.earn-flag{border-color:rgba(255,69,58,.38)}
.earn-hd{display:grid;grid-template-columns:44px minmax(0,1fr) auto;column-gap:12px;align-items:center}
.earn-av{position:relative;width:44px;height:44px}.earn-av .pic{position:absolute;inset:0}.earn-av .pic.mono{font-size:13px}
.earn-chips{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.ev2.earn-bad{color:#FFB0A8;background:rgba(255,69,58,.10);border-color:rgba(255,69,58,.40)}
.earn-card .earn-t{margin:10px 0 2px;font-size:17px;line-height:1.3;letter-spacing:-.008em}
.earn-alert{margin:8px 0 0;padding:8px 12px;border-radius:10px;background:rgba(255,69,58,.10);border:1px solid rgba(255,69,58,.35);color:#FFD2CD;font-size:13.5px;font-weight:600}
.earn-b{list-style:none;margin:10px 0 0;padding:0}.earn-b>li{position:relative;padding:6px 0 6px 28px;font-size:14px;line-height:1.5;color:var(--text2);overflow-wrap:anywhere}.earn-b>li+li{border-top:1px solid var(--line)}.earn-b b{color:var(--text);font-weight:600}
.earn-n{position:absolute;left:0;top:8px;width:19px;height:19px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:700;color:var(--text3);background:rgba(255,255,255,.06)}
.earn-pend{color:var(--text3);font-style:italic}
.earn-wh{margin-left:6px;font-size:12px;color:var(--gold)}
.earn-l{margin:4px 0 0;padding-left:16px}
.earn-more>summary{min-height:44px;display:flex;align-items:center;cursor:pointer;font-size:13px;font-weight:600;color:var(--text2)}.earn-more>.earn-b{margin-top:0}
.earn-links{margin:12px 0 0;padding-top:10px;border-top:1px solid var(--line2);font-size:13.5px;font-weight:600;color:var(--text3)}
.earn-band{margin:0 0 18px;max-width:760px}
.earn-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}.earn-row>.earn-card{margin:0}
.earn-row .earn-hd{grid-template-columns:44px minmax(0,1fr)}.earn-row .earn-chips{grid-column:2;justify-content:flex-start;margin-top:6px}
.earn-src li,.earn-past li{margin:6px 0;overflow-wrap:anywhere}.earn-ok{color:#7FE0A6;font-weight:700}
.earn-tw{overflow-x:auto}.earn-tw th,.earn-tw td{white-space:nowrap;font-size:13px}
.earn-jump{display:flex;gap:18px;flex-wrap:wrap;margin:4px 0 14px;font-size:13.5px;font-weight:600}.earn-jump a{min-height:44px;display:inline-flex;align-items:center}
.earn-sec>summary{min-height:44px;cursor:pointer}.earn-sec>summary h2{display:inline}
.earn-f{display:grid;gap:10px;max-width:560px;margin:0 0 18px}.earn-f input,.earn-f textarea{width:100%;min-height:44px;font:inherit;font-size:16px;padding:6px 12px;border-radius:10px;border:1px solid var(--line2);background:rgba(0,0,0,.25);color:var(--text)}.earn-f select{width:100%;font-size:16px}
.earn-f label{display:grid;gap:4px;font-size:13.5px;font-weight:600;color:var(--text2)}.earn-f .go{margin-left:0;justify-self:start}.earn-f .meta{margin:0}
@media (max-width:899px){
.earn-row{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding:0 16px;padding:2px 16px 8px;margin:0 -16px;scrollbar-width:none;overscroll-behavior-x:contain}.earn-row::-webkit-scrollbar{display:none}.earn-row>.earn-card{flex:0 0 min(86vw,420px);scroll-snap-align:start;margin:0;align-self:start}
.earn-card{padding:14px 14px 12px;border-radius:16px}
.earn-hd,.earn-row .earn-hd{grid-template-columns:40px minmax(0,1fr)}.earn-av{width:40px;height:40px}.earn-chips,.earn-row .earn-chips{grid-column:1/-1;justify-content:flex-start;margin-top:8px}
.earn-b>li{font-size:13.5px}
}
`;
// The More entry for /p/earnings (page({ earnings: true })), appended after Recommendations.
export const EARN_LINK = Object.freeze(["earnings", "Earnings", "/p/earnings"]);

// Phone alerts (web push, portal-alerts.js): the More link, only while push is on (page({ alerts: true })), and the
// settings page's style and script, appended only on /p/alerts (page({ alertsPage: true })); every other page is
// byte-identical with push off or on, apart from the link.
export const ALERTS_LINK = Object.freeze(["alerts", "Phone alerts", "/p/alerts"]);
export const ALERTS_STYLE = `.alerts .btns{margin:12px 0 4px}.al-list{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.al-row{display:flex;gap:14px;align-items:flex-start;min-height:44px;padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:rgba(255,255,255,.03);cursor:pointer}
.al-row input{flex:none;width:22px;height:22px;margin:2px 0 0;accent-color:var(--red)}.al-row input:disabled+.al-txt{opacity:.6}
.al-txt{display:grid;gap:2px}.al-txt b{font-size:15px;color:var(--text)}.al-txt .meta{margin:0}.al-est{color:var(--text2)}.al-warn{color:var(--text2)}.al-note{margin-top:18px}`;
// The settings script: this device's subscription lives in the browser, so the page asks the server for its choices
// (POST /p/api/push/state) and each toggle posts /p/api/push/prefs, reverting on a refusal. XMLHttpRequest, JSON bodies,
// same origin only; text is set with textContent only.
export const ALERTS_SCRIPT = `
(function () {
  var root = document.querySelector("[data-push-settings]");
  if (!root) return;
  var status = root.querySelector(".al-status");
  var say = function (t) { status.textContent = t; };
  var boxes = Array.prototype.slice.call(root.querySelectorAll("input[data-pref]"));
  var defaults = {};
  try { defaults = JSON.parse(root.dataset.defaults || "{}"); } catch (_) { defaults = {}; }
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  var standalone = navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  if (ios && !standalone) root.querySelector(".al-home").hidden = false;
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) { say("This browser cannot receive phone alerts."); return; }
  var endpoint = null;
  var show = function (prefs, on) {
    boxes.forEach(function (b) { b.checked = !!(prefs && prefs[b.dataset.pref]); b.disabled = !on; });
  };
  var keyBytes = function (s) {
    var t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) t += "=";
    return Uint8Array.from(atob(t), function (c) { return c.charCodeAt(0); });
  };
  var post = function (path, body) {
    return new Promise(function (resolve) {
      var x = new XMLHttpRequest();
      x.open("POST", path);
      x.setRequestHeader("content-type", "application/json");
      x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (_) {} resolve({ status: x.status, body: j || {} }); };
      x.onerror = function () { resolve({ status: 0, body: {} }); };
      x.send(JSON.stringify(body));
    });
  };
  var why = function (res) { return res.body.error || (res.status ? "HTTP " + res.status : "no connection"); };
  var current = function () {
    return navigator.serviceWorker.getRegistration("/p/").then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; });
  };
  var subscribed = function (res) {
    if (res.status === 200 || res.status === 201) { show(res.body.prefs, true); say("Alerts are on for this device."); return true; }
    say("Not turned on: " + why(res));
    return false;
  };
  var load = function () {
    return current().then(function (sub) {
      if (!sub) { endpoint = null; show(defaults, false); say("Alerts are off for this device."); return null; }
      endpoint = sub.endpoint;
      return post("/p/api/push/state", { endpoint: endpoint }).then(function (res) {
        if (res.status !== 200) { show(defaults, false); say("Could not read this device's choices: " + why(res)); return null; }
        if (res.body.subscribed) { show(res.body.prefs, true); say("Alerts are on for this device."); return null; }
        return post("/p/api/push/subscribe", sub.toJSON()).then(subscribed);
      });
    });
  };
  var actions = {
    on: function () {
      return Notification.requestPermission().then(function (p) {
        if (p !== "granted") { say("Notifications are not allowed for Zenith on this device."); return null; }
        return navigator.serviceWorker.register("/s/sw.js", { scope: "/p/" }).then(function () { return navigator.serviceWorker.ready; })
          .then(function (reg) { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(root.dataset.key) }); })
          .then(function (sub) { endpoint = sub.endpoint; return post("/p/api/push/subscribe", sub.toJSON()); })
          .then(subscribed);
      });
    },
    test: function () {
      return post("/p/api/push/test", {}).then(function (res) { say(res.status === 202 ? "A test is on its way." : "No test sent: " + why(res)); });
    },
    off: function () {
      return current().then(function (sub) {
        endpoint = null;
        show(defaults, false);
        if (!sub) { say("Alerts are off for this device."); return null; }
        var ep = sub.endpoint;
        return sub.unsubscribe().then(function () { return post("/p/api/push/unsubscribe", { endpoint: ep }); })
          .then(function () { say("Alerts are off for this device."); });
      });
    },
  };
  root.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest("button[data-push]") : null;
    if (!b || !actions[b.dataset.push]) return;
    b.disabled = true;
    Promise.resolve().then(actions[b.dataset.push]).catch(function () { say("That did not work on this device."); }).then(function () { b.disabled = false; });
  });
  root.addEventListener("change", function (e) {
    var b = e.target;
    if (!b || !b.dataset || !b.dataset.pref) return;
    var want = b.checked;
    if (!endpoint) { b.checked = !want; return; }
    var prefs = {};
    prefs[b.dataset.pref] = want;
    b.disabled = true;
    post("/p/api/push/prefs", { endpoint: endpoint, prefs: prefs }).then(function (res) {
      if (res.status === 200) { show(res.body.prefs, true); say("Saved."); return; }
      b.checked = !want;
      b.disabled = false;
      say("Not saved: " + why(res));
    });
  });
  say("Checking this device...");
  load().catch(function () { show(defaults, false); say("Could not check this device."); });
})();`;

// LABEL_REMOVE (label-remove.js): the Remove label control's style and script, appended only on the views portal.js
// lists in REMOVE_VIEWS while the switch is on (page({ remove: true })). The control itself is a native form inside
// <details> (portal-html.js removeControl), so it works without the script. The script only adds the same control to
// a card the owner grades in this page session (the grade panel's status turns "Graded ..."), built with DOM calls and
// textContent, replacing a control drawn for the card's earlier label (its label guard would refuse). Never on a "Just
// below your line" shelf card (article.card.near). Its shown_at is the page's time (body data-rm-at, from the server),
// and a sent form's button is disabled, so a second tap is never a second removal.
// A graded card has no status line (it is empty, so hidden), but the closed grade panel's empty row and its row gap
// still sat above the control, a blank gap under the tags. With the status empty and the panel closed (the script on),
// the control moves up by that gap, so its link sits where the status line would; its 44px tap area stays whole.
export const REMOVE_STYLE = `.ic .rm{grid-column:2/-1;margin:2px 0 0;font-size:12.5px;color:var(--text3)}
.js .ic:not(.open) .status:empty+.rm{margin-top:-12px}
.rm summary{min-height:44px;display:inline-flex;align-items:center;cursor:pointer;color:var(--text3);text-decoration:underline;text-decoration-color:rgba(183,194,212,.3);text-underline-offset:3px;list-style:none}
.rm summary::-webkit-details-marker{display:none}.rm[open] summary{color:var(--text2)}
.rmq{margin:2px 0 8px;color:var(--text2);font-size:13px;max-width:56ch}
.rm-yes{min-height:44px;padding:8px 16px;border-radius:10px;border:1px solid rgba(255,69,58,.5);background:rgba(255,69,58,.12);color:var(--text);font-size:14px;font-weight:600;cursor:pointer}
.rm-yes:hover{background:rgba(255,69,58,.22)}
@media (max-width:899px){.ic .rm{grid-column:1/-1}}`;
export const REMOVE_SCRIPT = `
(function () {
  var D = document;
  var at = D.body.getAttribute("data-rm-at") || "";
  var ret = function (card) { var p = location.pathname + location.search, r = p + "#" + card.id; return r.length <= 203 ? r : p; };
  D.addEventListener("submit", function (e) {
    var f = e.target, b = f && f.classList && f.classList.contains("rmf") ? f.querySelector(".rm-yes") : null;
    if (b) setTimeout(function () { b.disabled = true; }, 0);
  });
  window.addEventListener("pageshow", function (e) {
    if (e.persisted) D.querySelectorAll(".rm-yes").forEach(function (b) { b.disabled = false; });
  });
  var add = function (card) {
    var ic = card.querySelector(".ic"), gp = card.querySelector("form.gp");
    if (!ic || !gp || !card.id) return;
    var old = ic.querySelector("details.rm");
    if (old) old.parentNode.removeChild(old);
    var aux = card.classList.contains("aux");
    var det = D.createElement("details"); det.className = "rm";
    var sum = D.createElement("summary"); sum.textContent = "Remove grade"; det.appendChild(sum);
    var f = D.createElement("form"); f.className = "rmf"; f.method = "post"; f.action = "${"/p/api/label-remove"}";
    var hid = function (n, v) { var i = D.createElement("input"); i.type = "hidden"; i.name = n; i.value = v; f.appendChild(i); };
    hid("kind", aux ? "aux" : "coverage"); hid("item_id", gp.dataset.item || "");
    if (!aux && gp.dataset.ticker) hid("ticker", gp.dataset.ticker);
    if (at) hid("shown_at", at);
    hid("return", ret(card));
    var q = D.createElement("p"); q.className = "rmq";
    q.textContent = "Remove the grade you just gave? The card goes back to your earlier label, or to none. It stays in the item's history, marked removed.";
    f.appendChild(q);
    var b = D.createElement("button"); b.type = "submit"; b.className = "rm-yes"; b.textContent = "Yes, remove"; f.appendChild(b);
    det.appendChild(f);
    var st = ic.querySelector(".status");
    if (st && st.nextSibling) ic.insertBefore(det, st.nextSibling); else ic.appendChild(det);
  };
  if (!window.MutationObserver) return;
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      var t = m.target && m.target.nodeType === 1 ? m.target : m.target && m.target.parentElement;
      if (!t || !t.classList || !t.classList.contains("status")) return;
      var card = t.closest("article.card:not(.near)");
      if (card && /^Graded /.test(t.textContent || "")) add(card);
    });
  }).observe(D.body, { subtree: true, childList: true, characterData: true });
})();`;

// The zones and the label map the panel script uses. LABEL_MAP is score-bands.js OWNER_LABEL_MAP (a test asserts they
// agree; this module stays inside the brief's import closure, which does not hold score-bands.js).
export const LABEL_MAP = Object.freeze([[90, "high"], [70, "medium"], [30, "low"], [1, "noise"]]);
const ZONE_DATA = JSON.stringify(ZONES.map((z) => [z.lo, z.hi, z.band, z.label, z.text])).replace(/</g, "\\u003c");
const LABEL_DATA = JSON.stringify(LABEL_MAP);

// Tab state (owner, 2026-12-07): Coverage and Auxiliary each keep their place for the browser tab's session. This is the
// state logic alone, over a Storage-like store (sessionStorage in the page; null when storage is blocked: then nothing is
// kept and every tab tap is a plain link). It is kept as source text (TAB_STATE_JS), embedded in the page script as is,
// and the tests evaluate that same text, so they run the code the page runs. Not Function.prototype.toString: the
// deploy bundler keeps names by wrapping inner functions in a helper (__name) that exists only in the Worker bundle,
// so a function's printed source would throw in the browser. Keys: "zt:s:<tab>" a tab's last place { url, y, a, o } (its URL without src=,
// the scroll offset, the topmost visible card's id and that card's offset from the viewport top); "zt:go" the place a
// tab tap is opening { k, url, t }, read once by the next page; "zt:tap" the last tab tap { k, t }.
//   tap(k, active, now, fresh) a tap on tab k from the page of tab `active` (null elsewhere): two taps on the same tab
//                              within 350 ms -> { act: "reset", url: its For You } and its place forgotten; so too a second
//                              tap that a slow load held until the tab's new page showed (fresh: this page has been up
//                              350 ms or less, the first tap under 5 s ago); one tap on the tab already open
//                              -> { act: "top" }; else { act: "go", url } (its saved place, or its For You).
//   start(type, path, search, now)  on load: a reload (type "reload") or a home-screen launch (src=home) forgets both tabs
//                              and returns null; else the place to restore when this load is the tab tap's "go", else null.
//   save(k, url, y, a, o), get(k), clear(k), keyOf(path), clean(path, search).
export const TAB_STATE_JS = `function tabState(store) {
  var PATHS = { coverage: "/p/coverage", aux: "/p/aux" };
  var read = function (k) {
    if (!store) return null;
    try { var v = JSON.parse(store.getItem("zt:" + k) || "null"); return v && typeof v === "object" ? v : null; } catch (_) { return null; }
  };
  var write = function (k, v) {
    if (!store) return;
    try { if (v === null) store.removeItem("zt:" + k); else store.setItem("zt:" + k, JSON.stringify(v)); } catch (_) {}
  };
  var keyOf = function (path) { return path === PATHS.coverage ? "coverage" : path === PATHS.aux ? "aux" : null; };
  var clean = function (path, search) {
    var q = new URLSearchParams(search || "");
    q.delete("src");
    var s = q.toString();
    return path + (s ? "?" + s : "");
  };
  var mine = function (k, url) { return typeof url === "string" && !!PATHS[k] && (url === PATHS[k] || url.indexOf(PATHS[k] + "?") === 0); };
  var num = function (v) { var n = Math.round(Number(v)); return isFinite(n) ? n : 0; };
  var get = function (k) { var s = read("s:" + k); return s && mine(k, s.url) ? s : null; };
  var clear = function (k) { write("s:" + k, null); };
  return {
    PATHS: PATHS, keyOf: keyOf, clean: clean, get: get, clear: clear,
    save: function (k, url, y, a, o) {
      if (!mine(k, url)) return;
      write("s:" + k, { url: url, y: Math.max(0, num(y)), a: typeof a === "string" ? a : "", o: num(o) });
    },
    start: function (type, path, search, now) {
      var go = read("go");
      write("go", null);
      if (type === "reload" || new URLSearchParams(search || "").get("src") === "home") {
        clear("coverage"); clear("aux"); write("tap", null);
        return null;
      }
      var k = keyOf(path);
      if (!k || !go || go.k !== k || go.url !== clean(path, search) || !(now - go.t >= 0 && now - go.t < 15000)) return null;
      var s = get(k);
      return s && s.url === go.url ? s : null;
    },
    tap: function (k, active, now, fresh) {
      var last = read("tap");
      var gap = last && last.k === k ? now - last.t : -1;
      if (gap >= 0 && (gap <= 350 || (fresh === true && k === active && gap < 5000))) {
        write("tap", null); write("go", null); clear(k);
        return { act: "reset", url: PATHS[k] };
      }
      write("tap", { k: k, t: now });
      if (k === active) return { act: "top" };
      var s = get(k);
      if (s) { write("go", { k: k, url: s.url, t: now }); return { act: "go", url: s.url }; }
      write("go", null);
      return { act: "go", url: PATHS[k] };
    },
  };
}`;

// The 1-100 scale, kept as source text for the same reason as TAB_STATE_JS: the page script embeds it for the Grade panel of a
// card and ASK_SCRIPT for the Add news form, so the two are one. scale(p) turns the empty box p.sl into the track with its zones,
// notches and thumb, over a range input, and gives the plus and minus of p.root their work:
//   root    the element that holds the readout (.v the number, .zone its zone, .mean the zone's line) and the steppers, and
//           that takes the zone's colour
//   claude  Claude's score, marked on the track, or null: no mark
//   label   what the range is called;  empty: the words in place of the number while there is no grade
//   change(v, range)  after every change; v is null while there is no grade
// Returns { set(v), get() }. It draws nothing until the first set. Without a grade any touch gives one: a tap in the middle moves
// nothing, so the end of a touch (and a screen reader's click) counts too, and plus or minus begins there. Another button of the
// mouse, and a touch the system takes away, are no touch.
export const SCALE_JS = `function gradeScale(D, ZONES, reduce) {
    var MAJ = [10, 40, 70, 90], MIN = [20, 30, 50, 60, 80, 100], MID = 50;
    var zoneOf = function (v) { for (var i = 0; i < ZONES.length; i++) if (v >= ZONES[i][0] && v <= ZONES[i][1]) return ZONES[i]; return null; };
    var pct = function (v) { return ((v - 1) / 99 * 100) + "%"; };
    var el = function (tag, cls, text) { var e = D.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    var setZone = function (node, band) { node.className = node.className.replace(/\\bz-[a-z]+/g, "").trim() + (band ? " z-" + band : ""); };
    var scale = function (p) {
      var sl = p.sl, claude = p.claude, cur = null, lastZone = null, drag = false;
      var range = el("input");
      range.type = "range"; range.min = "1"; range.max = "100"; range.step = "1";
      range.setAttribute("aria-label", p.label);
      sl.classList.add("on");
      var segs = [[1, 10, "data", "Data"], [10, 40, "reject", "Reject"], [40, 70, "borderline", "Borderline"], [70, 90, "digest", "Digest"], [90, 100, "lead", "Lead"]];
      var trk = el("div", "trk");
      segs.forEach(function (s) {
        var zs = el("span", "zs " + s[2]); zs.style.left = pct(s[0]); zs.style.width = ((s[1] - s[0]) / 99 * 100) + "%"; trk.appendChild(zs);
        var zn = el("span", "zn " + (s[2] === "data" ? "sm" : s[2]), s[3]); zn.style.left = pct(s[0]); zn.style.width = ((s[1] - s[0]) / 99 * 100) + "%"; sl.appendChild(zn);
      });
      sl.appendChild(trk);
      var dl = el("span", "dl"); sl.appendChild(dl);
      for (var t = 10; t <= 100; t += 10) { var tk = el("span", "tk" + (MAJ.indexOf(t) >= 0 ? " mj" : "")); tk.dataset.v = String(t); tk.style.left = pct(t); sl.appendChild(tk); }
      [1, 10, 40, 70, 100].forEach(function (v) {
        if (claude !== null && Math.abs(v - claude) < 10) return;
        var n = el("span", "num" + (claude !== null && Math.abs(v - claude) < 16 ? " near" : ""), String(v)); n.style.left = pct(v); sl.appendChild(n);
      });
      if (claude !== null) {
        var cm = el("span", "cm"); cm.style.left = pct(claude); sl.appendChild(cm);
        var cl = el("span", "cl", "Claude " + claude); cl.style.left = pct(claude); sl.appendChild(cl);
      }
      var th = el("span", "th"); sl.appendChild(th);
      sl.appendChild(range);
      var vEl = p.root.querySelector(".ro .v"), zEl = p.root.querySelector(".zone"), mEl = p.root.querySelector(".mean");
      var set = function (v) {
        cur = v; range.value = String(v === null ? MID : v);
        var z = v === null ? null : zoneOf(v);
        th.hidden = zEl.hidden = !z;
        if (z) th.style.left = pct(v);
        if (z && claude !== null) {
          var a = Math.min(v, claude), b = Math.max(v, claude);
          dl.style.left = pct(a); dl.style.width = ((b - a) / 99 * 100) + "%"; dl.style.opacity = v === claude ? "0" : "0.9";
        } else dl.style.opacity = "0";
        vEl.textContent = z ? String(v) : p.empty;
        setZone(p.root, z && z[2]);
        zEl.textContent = z ? z[3] : "";
        var key = z && z[2] + z[0];
        if (lastZone && z && lastZone !== key && !reduce) { zEl.classList.remove("pop"); void zEl.offsetWidth; zEl.classList.add("pop"); }
        lastZone = key;
        mEl.textContent = z ? z[0] + "-" + z[1] + " · " + z[4] : "";
        p.change(v, range);
      };
      var snap = function (v) {
        for (var i = 0; i < MAJ.length; i++) if (Math.abs(v - MAJ[i]) <= 2) return MAJ[i];
        for (var k = 0; k < MIN.length; k++) if (Math.abs(v - MIN[k]) <= 1) return MIN[k];
        if (claude !== null && Math.abs(v - claude) <= 1) return claude;
        return v;
      };
      range.addEventListener("pointerdown", function (e) { if (e.button) return; drag = true; sl.classList.add("drag"); });
      var letGo = function () { var was = drag; drag = false; sl.classList.remove("drag"); return was; };
      var first = function () { if (cur === null) set(snap(Number(range.value))); };
      window.addEventListener("pointerup", function () { if (letGo()) first(); });
      window.addEventListener("pointercancel", letGo);
      range.addEventListener("input", function () {
        var v = Number(range.value); if (drag) v = snap(v);
        if (v !== cur && (MAJ.indexOf(v) >= 0 || MIN.indexOf(v) >= 0) && !reduce) {
          var f = sl.querySelector('.tk[data-v="' + v + '"]'); if (f) { f.classList.remove("flash"); void f.offsetWidth; f.classList.add("flash"); }
        }
        set(v);
      });
      range.addEventListener("click", first);
      p.root.querySelector(".step").hidden = false;
      p.root.querySelector(".dn").addEventListener("click", function () { set(cur === null ? MID : Math.max(1, cur - 1)); });
      p.root.querySelector(".up").addEventListener("click", function () { set(cur === null ? MID : Math.min(100, cur + 1)); });
      return { set: set, get: function () { return cur; } };
    };
    return { scale: scale, zoneOf: zoneOf, el: el };
  }`;

// The page script (progressive enhancement; every feature works or degrades with JavaScript off):
//   - the Grade panel: slider, steppers, Reset, the growing note, and the JSON post to the label route;
//   - approved logos fade in over the monograms (GET /p/logo once, then /p/logo/<key>?v=<sha8>);
//   - Next up: "Show all" in the rail, the phone strip's bottom sheet;
//   - Coverage and Auxiliary keep their place across tab taps (tabState), and Load more appends in place;
//   - the old Lead alerts block, now inert on every page (no view draws its [data-push-panel] since the Phone alerts
//     settings page replaced it); it is kept so every page keeps its pinned bytes, and goes with the next re-pin.
// The Phone alerts settings script (ALERTS_SCRIPT) is appended only on /p/alerts.
// XMLHttpRequest, JSON bodies, same origin only. Text is set with textContent only.
// The page script in named parts, in the order they run: one function from open to close, so a later part may use what an
// earlier one declares. The newer look (portal-look.js) builds its script from the same parts.
export const PAGE_JS = Object.freeze({
  // the helpers every part uses: D, ZONES, LABELS, reduce, labelFor, S, el, zoneOf, post(path, body, done), toast(text)
  open: `
(function () {
  var D = document;
  D.documentElement.classList.add("js");
  var ZONES = ${ZONE_DATA};
  var LABELS = ${LABEL_DATA};
  var DIR = ${DIRECTION_POINTS};
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var labelFor = function (v) { for (var i = 0; i < LABELS.length; i++) if (v >= LABELS[i][0]) return LABELS[i][1]; return null; };
  ${SCALE_JS}
  var S = gradeScale(D, ZONES, reduce), el = S.el, zoneOf = S.zoneOf;
  var post = function (path, body, done) {
    var x = new XMLHttpRequest();
    x.open("POST", path);
    x.setRequestHeader("content-type", "application/json");
    x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (_) {} done(x.status, j); };
    x.onerror = function () { done(0, {}); };
    x.send(JSON.stringify(body));
  };
  var toastT;
  var toast = function (text) {
    var t = D.querySelector(".toast");
    if (!t) return;
    t.querySelector(".msg").textContent = text;
    t.classList.add("on");
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.classList.remove("on"); }, 4000);
  };

`,
  // openCard(card, on) and gradeCard(card), run on every card of the page
  grade: `  // The Grade panel.
  var openCard = function (card, on) {
    card.classList.toggle("open", on);
    var b = card.querySelector(".gbtn");
    if (b) b.setAttribute("aria-expanded", on ? "true" : "false");
  };
  // One card's panel; run for the server's cards and again for the cards the pager appends.
  var gradeCard = function (card) {
    if (card.zg) return;
    card.zg = true;
    var art = card.parentElement;
    var form = card.querySelector("form.gp");
    var gb = card.querySelector(".gbtn");
    if (!form || !gb) return;
    gb.hidden = false;
    var claude = form.dataset.score === "" ? null : Number(form.dataset.score);
    var start = Number(form.dataset.start) || 50;
    var sl = form.querySelector(".sl"), num = sl.querySelector("input[name=owner_score]"), label = num.getAttribute("aria-label") || "Your grade";
    num.remove();
    var dEl = form.querySelector(".delta"), mEl = form.querySelector(".mean"), go = form.querySelector(".go"), rs = form.querySelector(".rs");
    rs.hidden = false;
    // Grading direction (lib.js DIRECTION_POINTS; the label route decides with the score it reads itself): one quiet
    // line when the grade shares Claude's label but lies DIR or more points from it (never in Noise: it stays noise).
    var gd = el("p", "gdir"); gd.hidden = true; mEl.parentNode.insertBefore(gd, mEl.nextSibling);
    var dirOf = function (v) {
      if (claude === null || labelFor(v) !== labelFor(claude) || labelFor(v) === "noise" || Math.abs(v - claude) < DIR) return "";
      return v < claude ? "too high" : "too low";
    };
    var scale = S.scale({ root: form, sl: sl, label: label, claude: claude, change: function (v) {
      if (claude === null) { dEl.textContent = "Claude has not graded it"; dEl.className = "delta"; }
      else {
        var d = v - claude;
        dEl.textContent = d === 0 ? "Same as Claude" : (d > 0 ? "+" : "−") + Math.abs(d) + " vs Claude";
        dEl.className = "delta" + (d > 0 ? " up" : d < 0 ? " dn" : "");
      }
      go.textContent = "Grade " + v;
      var dw = dirOf(v);
      gd.textContent = dw ? "Tells the grader: " + dw : ""; gd.hidden = !dw;
    } });
    rs.addEventListener("click", function () { scale.set(start); });
    var ta = form.querySelector(".note textarea");
    var fit = function () { ta.style.height = "42px"; var h = Math.min(ta.scrollHeight + 2, 180); ta.style.height = h + "px"; ta.style.overflowY = ta.scrollHeight + 2 > 180 ? "auto" : "hidden"; };
    ta.addEventListener("input", fit);
    gb.addEventListener("click", function () { openCard(card, !card.classList.contains("open")); });
    scale.set(start);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var v = scale.get();
      var status = card.querySelector(".status");
      var body = { item_id: Number(form.dataset.item), owner_score: v, label: labelFor(v) };
      if (form.dataset.ticker) body.ticker = form.dataset.ticker;
      var note = ta.value.trim();
      if (note) body.note = note;
      form.classList.add("busy");
      post(form.dataset.endpoint, body, function (s, j) {
        form.classList.remove("busy");
        if (!(s >= 200 && s < 300)) { status.textContent = "Not saved: " + (j.error || (s ? "HTTP " + s : "network error")); return; }
        var z = zoneOf(v);
        var d = claude === null ? 0 : v - claude;
        var diff = d ? " (" + (d > 0 ? "+" : "−") + Math.abs(d) + ")" : "";
        card.classList.add("graded");
        card.querySelector(".score .you").textContent = "You " + v + diff;
        var you = card.querySelector(".dial .you");
        if (you) you.setAttribute("stroke-dashoffset", String(-(v / 100) * 169.65 + 0.01));
        gb.querySelector("span").textContent = "Edit grade";
        card.classList.toggle("lead", v >= 90 || /\\bz-lead\\b/.test(card.className));
        start = v;
        ta.value = ""; fit();
        var text = "Graded " + v + " · " + z[3] + ".";
        if (j.label === "too_high" || j.label === "too_low") text += " Tells the grader: " + (j.label === "too_high" ? "too high" : "too low") + ".";
        var lift = j.lift;
        if (lift && lift.scope && lift.after > lift.before) text += " Similar cards on this " + lift.scope.kind + " rise +" + lift.after + (lift.in_force ? "." : " once the lift is on.");
        else if (lift && lift.scope && claude !== null && v > claude && lift.n_agree < lift.of) text += " Raise " + lift.n_agree + " of " + lift.of + " on this " + lift.scope.kind + ".";
        status.textContent = text;
        openCard(card, false);
        art.style.setProperty("--pc", getComputedStyle(form).getPropertyValue("--pc") || "rgba(232,199,123,.6)");
        art.classList.remove("pulse"); void art.offsetWidth; art.classList.add("pulse");
        var who = card.querySelector(".name .tk") || card.querySelector(".name b");
        toast("Graded " + (who ? who.textContent : "") + " " + v + " · " + z[3] + (claude === null ? "" : d === 0 ? " · same as Claude" : " · " + (d > 0 ? "+" : "−") + Math.abs(d) + " vs Claude"));
      });
    });
  };
  D.querySelectorAll("article.card > .ic").forEach(gradeCard);

`,
  // logos(nodes): the approved logos
  logos: `  // Approved logos fade in over the monogram (no layout shift: the picture's box is fixed). GET /p/logo once per page;
  // pictures the pager appends later use the same answer.
  var logoMap = null, logoAsked = false, logoWait = [];
  var logos = function (pics) {
    if (!pics.length) return;
    if (logoMap) { paintLogos(pics); return; }
    logoWait.push(pics);
    if (logoAsked) return;
    logoAsked = true;
    var x = new XMLHttpRequest();
    x.open("GET", "/p/logo");
    x.onload = function () {
      var j = null; try { j = JSON.parse(x.responseText); } catch (_) {}
      var L = j && j.logos;
      if (x.status !== 200 || !L) return;
      logoMap = L;
      logoWait.forEach(paintLogos); logoWait = [];
    };
    x.send();
  };
  var paintLogos = function (pics) {
    var L = logoMap;
    pics.forEach(function (p) {
      var k = p.getAttribute("data-logo");
      var m = Object.prototype.hasOwnProperty.call(L, k) ? L[k] : null;
      if (!m || !m.v) return;
      var img = new Image();
      img.alt = ""; img.decoding = "async";
      img.onload = function () {
        var w = el("span", "lgw"); w.appendChild(img);
        p.classList.add(m.bg === "self" ? "fit-cover" : m.fit === "wordmark" ? "fit-word" : "fit-mark", "bg-" + (m.bg || "any"));
        p.appendChild(w);
        requestAnimationFrame(function () { w.classList.add("in"); });
      };
      img.src = "/p/logo/" + encodeURIComponent(k) + "?v=" + encodeURIComponent(m.v);
    });
  };
  logos(D.querySelectorAll("[data-logo]"));

`,
  // the rail list and the bottom sheet
  nextup: `  // Next up: "Show all" in the rail, and the phone strip's bottom sheet.
  D.querySelectorAll(".nu .nu-more").forEach(function (b) {
    var nu = b.closest(".nu");
    var n = b.dataset.n;
    b.addEventListener("click", function () {
      var on = nu.classList.toggle("all");
      b.setAttribute("aria-expanded", on ? "true" : "false");
      b.querySelector("span").textContent = on ? "Show fewer" : "Show all " + n;
      if (!on) nu.querySelector(".nu-body").scrollTop = 0;
    });
  });
  var sheet = D.querySelector(".sheet"), bd = D.querySelector(".sheet-bd"), from = null;
  if (sheet && bd) {
    var open = function (n) {
      from = D.activeElement;
      sheet.classList.add("on"); bd.classList.add("on"); D.body.style.overflow = "hidden"; D.body.classList.add("sheet-open");
      var body = sheet.querySelector(".nu-body"); body.scrollTop = 0;
      if (n >= 0) {
        var r = body.querySelector('.nu-row[data-n="' + n + '"]');
        if (r) requestAnimationFrame(function () { body.scrollTop = Math.max(0, r.offsetTop - 44); r.classList.remove("flash"); void r.offsetWidth; r.classList.add("flash"); });
      }
      setTimeout(function () { sheet.focus({ preventScroll: true }); }, reduce ? 0 : 230);
    };
    var close = function () {
      if (!sheet.classList.contains("on") && location.hash !== "#" + sheet.id) return;
      sheet.classList.remove("on"); bd.classList.remove("on"); D.body.style.overflow = ""; D.body.classList.remove("sheet-open");
      if (location.hash === "#" + sheet.id) history.replaceState(null, "", location.pathname + location.search);
      if (from && from.focus) from.focus({ preventScroll: true });
    };
    D.querySelectorAll("[data-sheet]").forEach(function (a) {
      a.addEventListener("click", function (e) { e.preventDefault(); open(Number(a.getAttribute("data-sheet"))); });
    });
    sheet.querySelector(".x").addEventListener("click", function (e) { e.preventDefault(); close(); });
    bd.addEventListener("click", close);
    D.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });
  }

`,
  // the tabs keep their place; save() and plain(event)
  tabs: `  // Tab state (tabState above): Coverage and Auxiliary keep their place while this browser tab lives; two quick taps on
  // a tab open its For You at the top; a reload or a home-screen launch starts clean.
  var store = null;
  try { store = window.sessionStorage; store.setItem("zt:t", "1"); store.removeItem("zt:t"); } catch (_) { store = null; }
  var TS = (${TAB_STATE_JS})(store);
  var here = TS.keyOf(location.pathname), hold = false, saveT, shown = Date.now();
  // Back to this page from the back-forward cache: it is the page in view again, so it keeps its place again.
  window.addEventListener("pageshow", function (e) { if (e.persisted) { shown = Date.now(); hold = false; } });
  var save = function () {
    if (!here || hold) return;
    var a = "", o = 0, cs = D.querySelectorAll("main article.card[id]");
    for (var i = 0; i < cs.length; i++) { var r = cs[i].getBoundingClientRect(); if (r.bottom > 0) { a = cs[i].id; o = r.top; break; } }
    TS.save(here, TS.clean(location.pathname, location.search), window.pageYOffset, a, o);
  };
  var nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
  var navType = nav ? nav.type : "";
  var back = TS.start(navType, location.pathname, location.search, Date.now());
  // A reload of either tab starts clean on Coverage For You, at the top (the browser would otherwise put the reloaded
  // page back where it was). The scroll mode goes back to the browser's own before the page is left.
  if (navType === "reload" && here) {
    if (location.pathname + location.search !== TS.PATHS.coverage) { hold = true; location.replace(TS.PATHS.coverage); }
    else {
      if ("scrollRestoration" in history) {
        history.scrollRestoration = "manual";
        window.addEventListener("pagehide", function () { history.scrollRestoration = "auto"; });
      }
      var touched = false, toTop = function () { if (!touched) window.scrollTo(0, 0); };
      ["wheel", "touchstart", "keydown", "mousedown"].forEach(function (t) { window.addEventListener(t, function () { touched = true; }, { passive: true, once: true }); });
      toTop();
      requestAnimationFrame(toTop);
      window.addEventListener("load", function () { toTop(); setTimeout(toTop, 60); });
    }
  }
  if (back && back.y > 0) {
    var moved = false;
    var stop = function () { moved = true; };
    ["wheel", "touchstart", "keydown", "mousedown"].forEach(function (t) { window.addEventListener(t, stop, { passive: true, once: true }); });
    var place = function () {
      if (moved) return;
      var y = back.y, a = back.a ? D.getElementById(back.a) : null;
      if (a) y = a.getBoundingClientRect().top + window.pageYOffset - back.o;
      window.scrollTo(0, Math.max(0, y));
    };
    place();
    requestAnimationFrame(place);
    window.addEventListener("load", place);
    setTimeout(place, 400);
  }
  if (here) {
    window.addEventListener("scroll", function () { clearTimeout(saveT); saveT = setTimeout(save, 150); }, { passive: true });
    window.addEventListener("pagehide", save);
    D.addEventListener("visibilitychange", function () { if (D.visibilityState === "hidden") save(); });
  }
  var plain = function (e) { return e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey; };
  D.addEventListener("click", function (e) {
    if (plain(e) || !e.target.closest) return;
    var a = e.target.closest(".tabs > a, .side > a:not(.brand)");
    var k = a ? TS.keyOf(a.pathname) : null;
    if (!k || a.search) return;
    e.preventDefault();
    var now = Date.now(), r = TS.tap(k, here, now, now - shown <= 350);
    if (r.act === "top") { window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" }); return; }
    // A reset of the open tab keeps nothing of this page; any other tap first keeps this tab's place.
    if (r.act === "reset" && k === here) hold = true; else save();
    location.assign(r.url);
  });

`,
  // Load more in place
  pager: `  // The pager in place: GET the link's own page (XMLHttpRequest, a parsed document), append the cards this page does
  // not have yet before the pager, swap the pager for the new one, and keep the scroll. Any failure follows the link.
  var listNode = function (n) { return n.nodeType === 1 && (n.matches("article.card") || n.matches("div.group") || n.matches("details.dups")); };
  D.addEventListener("click", function (e) {
    if (plain(e) || !e.target.closest) return;
    var a = e.target.closest("p.pager > a.loadmore");
    if (!a) return;
    e.preventDefault();
    if (a.getAttribute("aria-busy") === "true") return;
    var href = a.getAttribute("href"), pager = a.parentNode, col = pager.parentNode, had = D.activeElement === a;
    a.setAttribute("aria-busy", "true");
    a.textContent = "Loading…";
    var want = a.href, x = new XMLHttpRequest();
    var fail = function () { location.href = href; };
    x.open("GET", href);
    x.responseType = "document";
    x.timeout = 20000;
    x.onerror = fail;
    x.ontimeout = fail;
    x.onload = function () { try { grow(x.status === 200 && x.responseURL === want ? x.response : null); } catch (_) { fail(); } };
    x.send();
    var grow = function (nd) {
      var ncol = nd && nd.querySelector("main .col");
      if (!ncol) throw new Error("page");
      var have = {};
      col.querySelectorAll("article.card[id]").forEach(function (c) { have[c.id] = true; });
      var list = Array.prototype.filter.call(ncol.children, listNode);
      var last = -1;
      list.forEach(function (n, i) { if (n.matches("article.card") && have[n.id]) last = i; });
      if (last < 0) throw new Error("list");
      var add = [], skip = true;
      list.slice(last + 1).forEach(function (n) {
        if (n.matches("article.card")) { skip = !!have[n.id]; if (!skip) add.push(n); }
        else if (n.matches("details.dups")) { if (!skip) add.push(n); }
        else { skip = false; add.push(n); }
      });
      // A day or band header with no new card under it is left out.
      add = add.filter(function (n, i) { return !n.matches("div.group") || (add[i + 1] && add[i + 1].matches("article.card")); });
      var heads = col.querySelectorAll(":scope > div.group");
      if (add[0] && add[0].matches("div.group") && heads.length && heads[heads.length - 1].textContent === add[0].textContent) add.shift();
      var nPager = null;
      Array.prototype.forEach.call(ncol.children, function (n) { if (n.matches("p:not(.line-note)") && n.querySelector(":scope > a.loadmore")) nPager = n; });
      add.forEach(function (n) { col.insertBefore(D.adoptNode(n), pager); });
      if (nPager) pager.replaceWith(D.adoptNode(nPager)); else pager.remove();
      var tile = D.querySelector(".rail .kpis"), nTile = nd.querySelector(".rail .kpis");
      if (tile && nTile) tile.closest(".panel").replaceWith(D.adoptNode(nTile.closest(".panel")));
      add.forEach(function (n) {
        if (!n.matches("article.card")) return;
        var ic = n.querySelector(":scope > .ic");
        if (ic) gradeCard(ic);
        logos(n.querySelectorAll("[data-logo]"));
      });
      try { history.replaceState(history.state, "", href); } catch (_) {}
      save();
      if (had) {
        var first = null;
        for (var i = 0; i < add.length && !first; i++) if (add[i].matches("article.card")) first = add[i].querySelector(".hl a") || add[i].querySelector("a, button:not([hidden])");
        var f = first || (nPager && nPager.querySelector("a"));
        if (f) f.focus({ preventScroll: true });
      }
    };
  });
`,
  // the end of the one function
  close: `})();
`,
  // the older Lead alerts panel, inert on every page
  push: `// Lead alerts (web push, Part E). Inert unless the page holds the panel, which the
// Brief view renders only while push is on and the viewer signed in through Access.
(function () {
  var panel = document.querySelector("[data-push-panel]");
  if (!panel) return;
  var status = panel.querySelector(".push-status");
  var say = function (t) { status.textContent = t; };
  var ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  var standalone = navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  if (ios && !standalone) panel.querySelector(".push-home").hidden = false;
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) { say("This browser cannot receive Lead alerts."); return; }
  var keyBytes = function (s) {
    var t = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
    while (t.length % 4) t += "=";
    return Uint8Array.from(atob(t), function (c) { return c.charCodeAt(0); });
  };
  var post = function (path, body) {
    return new Promise(function (resolve) {
      var x = new XMLHttpRequest();
      x.open("POST", path);
      x.setRequestHeader("content-type", "application/json");
      x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (_) {} resolve({ status: x.status, body: j }); };
      x.onerror = function () { resolve({ status: 0, body: {} }); };
      x.send(JSON.stringify(body));
    });
  };
  var why = function (res) { return res.body.error || ("HTTP " + res.status); };
  var actions = {
    on: function () {
      return Notification.requestPermission().then(function (p) {
        if (p !== "granted") { say("Notifications are not allowed for Zenith on this device."); return null; }
        return navigator.serviceWorker.register("/s/sw.js", { scope: "/p/" }).then(function () { return navigator.serviceWorker.ready; })
          .then(function (reg) { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(panel.dataset.key) }); })
          .then(function (sub) { return post("/p/api/push/subscribe", sub.toJSON()); })
          .then(function (res) { say(res.status === 200 || res.status === 201 ? "Lead alerts are on for this device." : "Not turned on: " + why(res)); });
      });
    },
    test: function () {
      return post("/p/api/push/test", {}).then(function (res) { say(res.status === 202 ? "A test will arrive within 5 minutes." : "No test queued: " + why(res)); });
    },
    off: function () {
      return navigator.serviceWorker.getRegistration("/p/").then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; }).then(function (sub) {
        if (!sub) { say("Lead alerts are off for this device."); return null; }
        var endpoint = sub.endpoint;
        return sub.unsubscribe().then(function () { return post("/p/api/push/unsubscribe", { endpoint: endpoint }); })
          .then(function () { say("Lead alerts are off for this device."); });
      });
    },
  };
  panel.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest("button[data-push]") : null;
    if (!b || !actions[b.dataset.push]) return;
    b.disabled = true;
    Promise.resolve().then(actions[b.dataset.push]).catch(function () { say("That did not work on this device."); }).then(function () { b.disabled = false; });
  });
})();`,
});
const SCRIPT = PAGE_JS.open + PAGE_JS.grade + PAGE_JS.logos + PAGE_JS.nextup + PAGE_JS.tabs + PAGE_JS.pager + PAGE_JS.close + PAGE_JS.push;

// The Ask tab (page({ ask: true }), ASK on): it takes Search's place in the phone tab bar, and Search leads the More list.
export const ASK_LINK = Object.freeze(["ask", "Add news", "/p/ask"]);
export const ASK_TABS = Object.freeze(["coverage", "aux", "ask"]);
// The Ask page's own style and script, emitted after the others, on that page only.
export const ASK_STYLE = `.ask{max-width:760px}.ask form:not(.gp){display:grid;gap:14px;margin:0 0 18px}.ask label{display:grid;grid-template-columns:minmax(0,1fr);gap:5px;font-size:13.5px;font-weight:600;color:var(--text2)}.ask label small{font-size:12.5px;font-weight:500;color:var(--text3)}
.ask input[type=text],.ask textarea,.ask select,.ask form:not(.gp) input[type=number]{display:block;width:100%;min-height:44px;font:inherit;font-size:16px;font-weight:400;padding:9px 12px;border-radius:10px;border:1px solid var(--line2);background:rgba(0,0,0,.25);color:var(--text)}
.ask textarea{resize:vertical}.ask ::placeholder{color:var(--text3);opacity:1}.ask select option{color:#111;background:#fff}.ask form:not(.gp) .go{margin-left:0;justify-self:start;flex:none}.ask .card{margin-bottom:14px}
.ask label.num{max-width:220px}.ask .grade [hidden]{display:none}.ask .gl{display:block;margin:0 0 5px;font-size:13.5px;font-weight:600;color:var(--text2)}.ask .none .ro .v{font-size:20px;letter-spacing:-.01em;color:var(--text2)}.ask .none .sl:focus-within .trk{box-shadow:0 0 0 3px var(--gold)}.ask .grade{overflow-wrap:normal}.ask .grade .zn{overflow:visible}.ask .clr{min-height:40px;padding:8px 10px;border:0;border-radius:0;background:none;color:var(--text2)}
.ask .btns .step button{min-height:0;padding:0;border:0;border-radius:0;background:none;font-weight:400}.ask .btns .step button+button{border-left:1px solid var(--line2)}.ask .btns .step button:hover{background:rgba(255,255,255,.06)}.ask .hint{margin:0 0 14px;font-size:12.5px;color:var(--text3);overflow-wrap:anywhere}.ask form .hint{margin:0}
.ask input[type=file]{width:100%;min-width:0;min-height:44px;font:inherit;font-size:13px;font-weight:500;color:var(--text3);cursor:pointer}.ask .file-bad{font-size:13.5px;color:var(--gold)}
.ask input[type=file]::file-selector-button{min-height:40px;margin:0 12px 0 0;padding:0 16px;border-radius:999px;font:inherit;font-weight:600;color:var(--text);border:1px solid var(--line2);background:rgba(255,255,255,.04);cursor:pointer}
.ask label.keep{grid-template-columns:22px minmax(0,1fr);gap:2px 12px;align-items:center;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--card);color:var(--text);font-size:14.5px;cursor:pointer}.keep input{width:20px;height:20px;margin:0;accent-color:var(--red-fill)}.keep small{grid-column:2}
.ask .ans{padding:14px 16px;border-radius:14px;border:1px solid var(--line2);background:rgba(255,255,255,.03);margin:0 0 14px}.ask .ans b{display:block;font-size:16px;color:var(--text);margin:0 0 3px;overflow-wrap:anywhere}.ask .ans p{margin:0;color:var(--text2);font-size:14px;overflow-wrap:anywhere}
.ask .ans.me{border-color:rgba(232,199,123,.35);background:rgba(232,199,123,.06)}.ask .ans form{margin:14px 0 0}
.ask summary u{color:#A9C8FF;text-underline-offset:3px}.ask .small>summary{gap:0 5px;flex-wrap:wrap}.ask .ans summary,.ask .small>summary{min-height:44px;list-style:none;display:flex;align-items:center;cursor:pointer;font-size:13.5px;font-weight:600;color:var(--text2)}.ask .ans details[open]>label{margin-bottom:12px}.ask h2{margin:26px 0 10px}
.ask .msg{position:relative;border:1px solid var(--line2);border-radius:18px;background:rgba(0,0,0,.25)}.ask .msg:focus-within{border-color:rgba(232,199,123,.5)}.ask .msg>label{padding:12px 16px 0;gap:2px}.ask .msg>label textarea{min-height:130px;padding:6px 0 8px;border:0;border-radius:0;background:none;outline:none}
.ask .plus>summary{min-height:44px;margin:0 16px;list-style:none;display:flex;align-items:center;gap:10px;cursor:pointer;font-size:13.5px;font-weight:600;color:var(--text2)}.ask .plus>summary::-webkit-details-marker{display:none}.ask .plus .pl{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:50%;border:1px solid var(--line2);font-size:20px;font-weight:400;line-height:1;color:var(--text)}.ask .plus[open] .pl{transform:rotate(45deg)}.ask .more-in{display:grid;gap:14px;padding:8px 16px 14px}
.ask .msg .grade{margin-top:8px;padding:14px 16px;border-top:1px solid var(--line)}.ask .msg .gpi{padding:0;border:0;background:none}.ask .say{position:absolute;bottom:0;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)}
.ask .sent{width:fit-content;max-width:min(88%,600px);margin:0 0 14px auto;padding:11px 16px;border-radius:18px 18px 5px 18px;border:1px solid var(--line2);background:rgba(255,255,255,.07);overflow-wrap:anywhere}.ask .sent p{margin:0;white-space:pre-wrap;font-size:14.5px;color:var(--text)}.ask .sent a{color:#A9C8FF;text-underline-offset:3px}.ask .sent small{display:block;margin-top:4px;font-size:12.5px;color:var(--text3)}
.ask .btns{gap:8px;margin:10px 0 0}.ask>.btns{margin:0 0 22px}.ask .btns form{margin:0}.ask .btns form .go{min-height:44px;padding:0 22px;border:0;border-radius:12px;background:var(--red-fill);color:#fff;font-weight:700}.ask .pill{display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 16px;border-radius:999px;border:1px solid var(--line2);background:rgba(255,255,255,.04);color:var(--text);font:inherit;font-size:13px;font-weight:600;text-decoration:none;cursor:pointer;list-style:none}
.ask .pill:hover{background:rgba(255,255,255,.08)}.ask .pill::-webkit-details-marker{display:none}.ask .btns details[open]{flex:1 0 100%;min-width:0}.ask .btns details[open]>.pill{border-color:var(--red)}.ask .btns details[open]>form{margin:12px 0 6px}
.ask .panel{padding:2px 18px;border-radius:18px;border:1px solid var(--line);background:var(--card);margin:0 0 12px}.ask .lines{list-style:none;margin:0;padding:0}.ask .lines>li{display:grid;grid-template-columns:76px minmax(0,1fr);gap:4px 14px;align-items:baseline;padding:13px 0;border-top:1px solid var(--line)}.ask .lines>li:first-child{border-top:0}
.ask .k{font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;color:var(--text3)}.ask .w{min-width:0;font-size:14px;color:var(--text2);overflow-wrap:anywhere}.ask .w b{color:var(--text);font-weight:600}.ask .w .z{color:var(--c-digest)}.ask .w .y{color:var(--gold)}
.ask .reqs{list-style:none;margin:0 0 22px;padding:0;display:grid;gap:8px}.ask .reqs a{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 12px;align-items:baseline;padding:11px 14px;border-radius:12px;border:1px solid var(--line);background:var(--card);text-decoration:none}.ask .reqs a:hover{border-color:var(--line2);background:var(--card-hi)}
.ask .no{min-width:20px;font-weight:700;color:var(--text3);font-size:12.5px;white-space:nowrap}.ask .t{overflow-wrap:anywhere;font-size:14.5px;color:var(--text)}.ask .s{font-size:12.5px;font-weight:700;color:var(--text2);white-space:nowrap}.ask .s.me{color:var(--gold)}.ask .d{grid-column:2/-1;font-size:12.5px;color:var(--text3);overflow-wrap:anywhere}
@media (max-width:899px){.ask form:not(.gp) .go{width:100%}.ask .lines>li{grid-template-columns:minmax(0,1fr)}.ask .panel{padding:2px 14px;border-radius:16px}.ask .reqs a{grid-template-columns:auto minmax(0,1fr)}.ask .s{grid-column:2}}
`;
// The grade the reader states in a message ("I would rate this 87", "grade: 87", "87/100"), or null. Kept as source text like SCALE_JS.
// Only the reader's own grade counts: a number after "I would rate this" and the like, after such words that open a part of a sentence,
// after "my grade" or "grade", or an "87/100" that stands by itself. A denied one, one said of Zenith or of somebody else, and any other
// number out of 100 do not. When what follows makes it money, a percentage, a date, a count, a range or a limit, or when the same sentence
// or another one holds a second grade, there is none: what is unclear is left to the reader. The words are only ever read here, on the page:
// the reader sees the number on the scale before Send, and the server takes the grade from its own field.
export const GRADE_WORDS_JS = String.raw`function gradeInWords(message) {
    if (message.length > 5000) return null;
    var ABOUT = "(?:(?:about|around|roughly|maybe|probably|perhaps|solid|strong|an?|as|at) ){0,3}$";
    var THING = "(?:it|(?:this|that)(?: (?:one|article|story|news|piece|item|link))?|the (?:article|story|news|piece|item|link))";
    var IS = " ?(?:(?:is|of|would be|should be|:|=|-|–|—) ?){0,2}";
    var OPENS = "(?:^|[\\n.,;:!?()] ?|(?:^| )[-–—] ?|\\b(?:and|but|so|then) )(?:please )?";
    var I = "\\bI(?:['’](?:d|ll)| would| will| might| could| want to)?(?: (?:personally|still|also|probably|only|just|rather|definitely|easily|now|then|say|think)){0,3} ";
    var OWN = [
      I + "(?:rated?|graded?|scored?|mark(?:ed)?|rank(?:ed)?|give|gave|put) " + THING + ",?:?\\s" + ABOUT,
      I + "(?:rate|grade|score) " + ABOUT,
      "\\bI(?:['’]m| am) (?:giving|rating|grading) " + THING + ",?:?\\s" + ABOUT,
      OPENS + "(?:would |will )?(?:rate|grade|score|mark|rank|give|giving|put) " + THING + ",?:?\\s" + ABOUT,
      OPENS + "(?:an? |overall )*grade" + IS + ABOUT,
      "(?:^|[\\n.!?] ?)(?:overall )?(?:score|rating)" + IS + ABOUT,
      "\\bmy (?:own |overall )?(?:grade|score|rating)(?: (?:here|for (?:it|this)))?" + IS + ABOUT,
      "(?:" + I + "(?:give|gave) " + THING + "|\\b(?:deserves|merits|worth)) (?:an? )?(?:grade|score|rating)" + IS + ABOUT
    ].map(function (x) { return new RegExp(x, "i"); });
    // "... its size stated grade 87", at the end of a line; not "steel grade 80" or "its grade 40".
    var LAST = /(\S+) grade ?:? ?$/i, NO_LAST = /(?:['’]s|\b(?:the|its|their|his|her|your|of|in|a|no|above|over|below|under|least|most|than|to|high|low|top|investment|credit|safety|steel|alloy|metal|alumini?um|titanium|stainless|iron|copper|material|armou?r|fuel))$/i;
    // "87/100" with nothing before it in its part of the sentence, or after "I'd say".
    var ALONE = /(?:(?:^|[\n.,;!?] ?| [-–—] ?)\(?|\bI(?:['’]d| would) (?:say|go with) )(?:(?:about|around|an?|solid|strong) ){0,2}$/i;
    var DENIED = /(?:\b(?:not|never|cannot|how|should|would|could|do|did|does|can|will|may)|n['’]t) $/i;
    var DOUBT = /(?:\b(?:not|never|cannot)|n['’]t) (?:\S+ )?(?:think|believe I|say|mean|agree|expect|sure|feel)\b|\b(?:if|unless|whether|doubt)\b/i;
    var OTHERS = /\b(?:zenith|claude|grader|model|system|machine|they|he|she|you|analysts?|broker|bank|consensus|street|boss|colleague)\b/i;
    var MISSED = /\bzenith (?:(?:has|had) )?(?:missed|misses|should|must|needs|did ?n|does ?n|never|overlooked|skipped|left)\b/ig;
    var RANGE = /\d ?(?:[-–—:\/]|to|or|and|through) ?$/i;
    var NEXT = /^(?: ?$|[.,;:!?)"”'’]+(?:\s|$)| ?\n| \(| [-–—] (?!\d)| (?:points?|pts)\b| (?:because|since|as|given|due|for|but|and|so|if|with|though|although|please|thanks|overall|personally|here|it|this|that|in my)\b)/i;
    var MORE = /^ ?[,;(]? ?(?:(?:and|or|maybe|perhaps|even|an?|[-–—]) )*(?:(?:up(?! from)|above|over|higher|more|below|under|lower|less|plus|minimum|maximum|min|max|at (?:least|most))\b|\d)/i;
    var ASIDE = /(?:\b(?:of|from|not|than|top|first|last|next|phase|page|on|in|by|since|until|for|the|january|february|march|april|may|june|july|august|september|october|november|december)|[$€£¥#]) ?$/i;
    // An address is no words: a part of one that looks like a grade is not read.
    var text = message.replace(/\r/g, "").split(/(\s+)/).map(function (w) { return /:\/\/|^www\.|[a-z0-9]\.[a-z]{2,}\//i.test(w) ? " " : w; }).join("").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n");
    var number = /\d+/g, found = null, at = -1, others = [], start = 0, stop = /[.!?;](?=\s)|[^:\n]\n/g, m, b;
    // The part of a text after the last match.
    var after = function (s, r) { var x, i = 0; r.lastIndex = 0; while ((x = r.exec(s))) i = x.index + x[0].length; return s.slice(i); };
    while ((m = number.exec(text))) {
      while ((b = stop.exec(text)) && b.index < m.index) start = b.index + b[0].length;
      stop.lastIndex = b ? b.index : text.length;
      var from = Math.max(0, m.index - 200), before = (from ? "x" : "") + text.slice(from, m.index), next = text.slice(m.index + m[0].length, m.index + m[0].length + 60);
      if (/[^\s(:="“'‘]$/.test(before) || RANGE.test(before)) continue;
      var valid = /^(?:[1-9]\d?|100)$/.test(m[0]), hundred = /^ ?(?:\/|out of\b) ?100(?!\d)/i.exec(next);
      if (hundred) next = next.slice(hundred[0].length);
      var clear = valid && NEXT.test(next) && !MORE.test(next), said = false, sentence = text.slice(Math.max(from, start), m.index);
      var denied = function (s) { return DENIED.test(s) || DOUBT.test(after(s, /[.,;:!?\n()–—]|\b(?:but|so|because|and)\b/ig)); };
      OWN.forEach(function (r) { var x = r.exec(before); if (x && !denied(before.slice(0, x.index))) said = true; });
      var last = LAST.exec(before);
      if (last && !NO_LAST.test(last[1]) && !denied(before.slice(0, last.index)) && /^[.!]?(?:\n|$)/.test(next)) said = true;
      if (hundred && clear && ALONE.test(before)) said = true;
      if (said && OTHERS.test(after(sentence, /\b(?:I|my)\b/ig).replace(MISSED, ""))) said = false;
      if (!said) {
        if (clear && !ASIDE.test(before) && !OTHERS.test(after(sentence, /[,;:()–—]|\bI\b/ig))) others.push([Number(m[0]), start]);
        continue;
      }
      if (!clear || (found !== null && found !== Number(m[0]))) return null;
      found = Number(m[0]); at = start;
    }
    return others.some(function (o) { return o[1] === at && o[0] !== found; }) ? null : found;
  }`;
// The grade is given on the card's own scale (SCALE_JS). The number box of the page without script stays the form's field, out of
// sight, so the browser itself brings a grade back with the rest of the form (also after its back button: pageshow). The scale
// begins without a grade, and then a new article sends no grade at all; a change of a request does send the empty box, because
// that is how a grade is taken off.
// On the form with the message, a grade that the message states (GRADE_WORDS_JS) stands on the scale while the reader has not touched it;
// after a touch, Clear included, the words change nothing. A form that comes back filled (refused, or the browser's back button) counts
// as touched when its grade is not the one in its words.
// A chosen PDF that is too large never leaves the device: the reason stands under its box, which is empty again. Without
// script the server says the same, with everything typed still there (ask-send.js readFile).
export const ASK_SCRIPT = `
(function () {
  ${SCALE_JS}
  ${GRADE_WORDS_JS}
  var S = gradeScale(document, ${ZONE_DATA}, window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  document.querySelectorAll(".grade").forEach(function (g) {
    var box = g.querySelector(".num"), num = box.querySelector("input"), clear = g.querySelector(".clr"), range;
    var message = num.form.elements.message, touched = false, filling = false, say = message && num.form.querySelector(".say"), later;
    box.hidden = true;
    g.querySelector(".scale").hidden = false;
    var s = S.scale({ root: g, sl: g.querySelector(".sl"), label: "Your grade, 1 to 100", empty: "Slide to grade", claude: null, change: function (v, r) {
      range = r;
      var typed = v === null ? "" : String(v);
      if (num.value !== typed) num.value = typed;
      r.setAttribute("aria-valuetext", v === null ? "No grade yet" : v + ", " + S.zoneOf(v)[3]);
      g.classList.toggle("none", v === null);
      clear.hidden = v === null;
      if (!filling) { touched = true; clearTimeout(later); }
    } });
    // Told to a screen reader once the typing rests: the reader is in the message then, not on the scale.
    var tell = function (v) { clearTimeout(later); if (say) later = setTimeout(function () { say.textContent = v === null ? "No grade on the scale" : "Your grade: " + v + ", from your message"; }, 700); };
    var fill = function (v) { filling = true; s.set(v); filling = false; };
    var sync = function () {
      var v = Number(num.value); v = v >= 1 && v <= 100 && v % 1 === 0 ? v : null;
      touched = Boolean(message) && v !== gradeInWords(message.value);
      fill(v);
    };
    if (message) message.addEventListener("input", function () { var v = touched ? null : gradeInWords(message.value); if (!touched && v !== s.get()) { fill(v); tell(v); } });
    clear.addEventListener("click", function () { s.set(null); range.focus(); });
    sync();
    range.addEventListener("click", function () { touched = true; });
    window.addEventListener("pageshow", sync);
    num.form.addEventListener("formdata", function (e) { if (s.get() === null && !num.form.elements.request_id) e.formData.delete("want_score"); });
  });
  // A PDF or a text that the browser brought back with the form is not left behind a closed fold.
  window.addEventListener("pageshow", function () {
    document.querySelectorAll(".plus textarea").forEach(function (t) { if (t.value) t.closest("details").open = true; });
    document.querySelectorAll("details input[type=file]").forEach(function (f) { if (f.files.length) f.closest("details").open = true; });
  });
  document.addEventListener("change", function (e) {
    var box = e.target, max = box && box.dataset ? Number(box.dataset.mb) : 0;
    if (!max || box.type !== "file") return;
    var said = box.parentNode.querySelector(".file-bad"), file = box.files && box.files[0];
    if (said) said.remove();
    if (!file || file.size <= max * 1048576) return;
    box.value = "";
    said = document.createElement("span");
    said.className = "file-bad";
    said.setAttribute("role", "alert");
    said.textContent = "This PDF is " + Math.ceil(file.size / 1048576) + " MB. The limit is " + max + " MB. Paste the text or the link instead.";
    box.parentNode.appendChild(said);
  });
})();`;

// Nav icons (inline SVG, shell-owned markup).
const ICON = {
  ask: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 16h-7l-4.5 3.5V16H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 5 5z"/><path d="M12 8v5M9.5 10.5h5"/></svg>`,
  coverage: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/></svg>`,
  aux: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M4 12a8 8 0 0 1 16 0M6.5 17.5a8 8 0 0 0 11 0"/></svg>`,
  search: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`,
  more: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/></svg>`,
};

const navLink = (active, icons = false) => ([key, label, href]) => html`<a href="${href}"${key === active ? html` aria-current="page"` : ""}>${
  icons && ICON[key] ? ICON[key] : ""}${label}</a>`;

function footer(mode, copy) {
  if (mode === "access") return html`<footer>Signed in through Access</footer>`;
  // Behind the sign-in gate: the gate's own account page and sign-out (same origin, the gate's paths).
  if (mode === "gate") {
    return html`<footer>Signed in · <a href="/account">Account</a> · <form method="post" action="/logout"><button type="submit">Sign out</button></form></footer>`;
  }
  if (mode === "session") {
    return html`<footer>Signed in on this device · <form method="post" action="/p/logout"><button type="submit">Sign out</button></form>${copy ? "" : html` · <a href="/p/pair">Pair a device</a>`}</footer>`;
  }
  return "";
}

// "Wednesday 2 December" in New York time (fixed English).
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function eyebrowDate(now = Date.now()) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(new Date(now)).map((x) => [x.type, x.value]));
    const d = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
    return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  } catch {
    return "";
  }
}

// What stands in <head> before the style. bg: the page's ground, the colour of the phone's status bar.
export const headTags = (title, bg = THEME_BG) => html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="${bg}">
<link rel="manifest" href="/s/manifest.webmanifest" crossorigin="use-credentials">
<link rel="apple-touch-icon" href="${ICON_180}">
<link rel="icon" type="image/png" sizes="32x32" href="${ICON_32}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Zenith">
<title>${title ? `${title} · Zenith` : "Zenith"}</title>`;

// page({ title, active, body, nonce, mode, bare, recs, head, rail, now }) -> the full HTML document.
// bare: no nav and no footer (the sign-in page, error pages).
// recs: true only with RECS=on (portal.js passes deps.recsOn === true); it appends the
// Recommendations link to a local copy of NAV (the side nav and the phone's More list). NAV itself
// never changes.
// head: markup beside the title (the feed tabs' For You / Latest switch); rail: the laptop right rail (the feed
// tabs' counts and Next up), hidden below 1240 px, where the page body carries its own strip.
// earnings: true only while EARNINGS is not off (portal.js passes earningsOn(env)); it appends the Earnings link
// (EARN_LINK) to the local nav copy, after Recommendations, and EARN_STYLE after STYLE in the one style element. Absent
// or anything but true: the page as before, byte for byte. Bare pages never carry either.
// remove: true only on portal.js REMOVE_VIEWS while LABEL_REMOVE is on: REMOVE_STYLE after the styles, the page's time
// on the body (data-rm-at, the script's shown_at) and REMOVE_SCRIPT after the script. Absent or anything but true: the page as before, byte for byte.
// copy: the id of an analyst's copy, where nobody pairs a device: the footer leaves that link out. null: as before.
// ask: true only while ASK is on (portal.js passes askOn(env)): the Ask tab (ASK_LINK, ASK_TABS), and ASK_STYLE and
// ASK_SCRIPT on the Ask page itself. Absent or anything but true: the page as before, byte for byte.
export function page({ title, active = "", body, nonce, mode = "", bare = false, recs = false, head = "", rail = "", now = Date.now(), earnings = false, remove = false,
  alerts = false, alertsPage = false, ask = false, copy = null }) {
  const base = recs === true ? [...NAV, ["recs", "Recommendations", "/p/recs"]] : NAV;
  const withEarn = earnings === true ? [...base, EARN_LINK] : base;
  const withAlerts = alerts === true ? [...withEarn, ALERTS_LINK] : withEarn;
  const nav = ask === true ? withAlerts.flatMap((x) => (x[0] === "search" ? [ASK_LINK, x] : [x])) : withAlerts;
  const inBar = ask === true ? ASK_TABS : TABS;
  const tabs = nav.filter(([k]) => inBar.includes(k));
  const more = nav.filter(([k]) => !inBar.includes(k));
  // A page under More marks "More" as current; the menu stays closed, so it never covers the page on open.
  const moreOpen = more.some(([k]) => k === active);
  const brand = html`<a class="brand" href="${HOME}"><span class="mark" aria-hidden="true"></span><b>Zenith</b></a>`;
  return `<!doctype html>${html`<html lang="en"><head>${headTags(title)}
<style nonce="${nonce}">${raw(STYLE)}${earnings === true && !bare ? raw(EARN_STYLE) : ""}${remove === true && !bare ? raw(REMOVE_STYLE) : ""}${alertsPage === true && !bare ? raw(ALERTS_STYLE) : ""}${ask === true && active === "ask" && !bare ? raw(ASK_STYLE) : ""}</style></head>
<body${bare ? html` class="bare"` : ""}${remove === true && !bare ? html` data-rm-at="${new Date(now).toISOString()}"` : ""}><div class="corona" aria-hidden="true"><div class="disc"></div></div>
<div class="app">${bare ? "" : html`<div class="sidecol"><nav class="side" aria-label="Sections">${brand}${tabs.map(navLink(active, true))}<p class="more-h">More</p>${more.map(navLink(active))}</nav></div>
<div class="mhead">${brand}<a class="sbtn" href="/p/search" aria-label="Search">${ICON.search}</a></div>`}
<main${rail ? html` class="has-rail"` : ""}><div class="col">
<header class="phead"><div>${bare ? "" : html`<div class="eyebrow">${eyebrowDate(now)}</div>`}<h1>${title || ""}</h1></div>${head || ""}</header>
${body}
</div>${rail ? html`<aside class="rail" aria-label="Summary">${rail}</aside>` : ""}</main>${bare ? "" : footer(mode, copy)}</div>
${bare ? "" : html`<nav class="tabs" aria-label="Sections">${tabs.map(navLink(active, true))}<details><summary${
    moreOpen ? html` aria-current="page"` : ""}>More</summary><div class="more">${more.map(navLink(active))}</div></details></nav>
<div class="toast" role="status" aria-live="polite"><span class="ok" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="m5 12 5 5 9-10"/></svg></span><span class="msg"></span></div>`}
<script nonce="${nonce}">${raw(SCRIPT)}${remove === true && !bare ? raw(REMOVE_SCRIPT) : ""}${alertsPage === true && !bare ? raw(ALERTS_SCRIPT) : ""}${ask === true && active === "ask" && !bare ? raw(ASK_SCRIPT) : ""}</script></body></html>`}`;
}

export function htmlResponse(doc, nonce, status = 200, extra = {}) {
  return new Response(doc, { status, headers: portalHeaders(nonce, { "content-type": "text/html; charset=utf-8", ...extra }) });
}

// A short message page (sign-in failures, 403, 404, 405). Fixed text only. draw: the page template (portal-look.js pageFor).
export function messagePage(title, text, status, { link = null, extra = {}, draw = page } = {}) {
  const nonce = newNonce();
  const body = html`<p>${text}</p>${link ? html`<p><a href="${link[0]}">${link[1]}</a></p>` : ""}`;
  return htmlResponse(draw({ title, body, nonce, bare: true }), nonce, status, extra);
}

// The generic 500: fixed text, never the error.
export function errorPage(nonce = newNonce(), draw = page) {
  return htmlResponse(draw({ title: "Error", body: html`<p>Something went wrong. Try again.</p>`, nonce, bare: true }), nonce, 500);
}
