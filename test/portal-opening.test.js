// The opening (setting OPENING, worker/src/portal-opening.js and portal-opening-film.js): when it plays, that its cover never
// stays, and that no page but Coverage carries anything of it. The scripts are run as the page runs them, over a small stand-in
// for the browser. Made-up data only (helpers/look-site.js, example.com).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";
import { loadWorkerModule, pfetch } from "./helpers/portal.js";
import { NOW, lookSite } from "./helpers/look-site.js";

hookJsonImports();
const { worker } = await loadWorkerModule();
const { lookOn, openingOn } = await import("../worker/src/look-mode.js");
const { DUE_JS, OPENING_SCRIPT, SEEN_SCRIPT, AWAY_MS, START_MS, WHOLE_MS, NOTE_MS, FADE_MS } = await import("../worker/src/portal-opening.js");
const { MANIFEST } = await import("../worker/src/portal-static.js");
const { FILM_JS, FILM_URL, FILM_PATH, FILM_SECONDS, SLOW_MS } = await import("../worker/src/portal-opening-film.js");
const { PORTAL_CSP } = await import("../worker/src/portal-shell.js");

const MIN = 60_000;
const due = new Function(`return (${DUE_JS})`)();
const first = { launch: false, visit: null, seen: null, now: NOW, type: "navigate", hidden: false, calm: false };

test("OPENING is on unless it is exactly off, trimmed, in any case, and only in the newer look", () => {
  for (const OPENING of [undefined, null, "", "on", "ON", "yes", "0", "of"]) assert.equal(openingOn({ LOOK: "on", OPENING }), true, String(OPENING));
  for (const OPENING of ["off", "OFF", " Off ", "off\n"]) assert.equal(openingOn({ LOOK: "on", OPENING }), false, JSON.stringify(OPENING));
  for (const env of [undefined, null, {}, { LOOK: "off" }, { OPENING: "on" }, { LOOK: "", OPENING: "on" }]) { assert.equal(lookOn(env), false); assert.equal(openingOn(env), false, JSON.stringify(env)); }
});

test("when it plays in a browser tab: the first page of a visit, and Zenith not on screen for an hour", () => {
  assert.equal(AWAY_MS, 60 * MIN);
  const seen = (ms) => String(NOW - ms);
  for (const [name, v, want] of [
    ["the first ever", {}, true],
    ["closed for ten seconds", { seen: seen(10_000) }, false],
    ["ten minutes", { seen: seen(10 * MIN) }, false],
    ["half an hour", { seen: seen(30 * MIN) }, false],
    ["just under an hour", { seen: seen(60 * MIN - 1) }, false],
    ["an hour", { seen: seen(60 * MIN) }, true],
    ["a day", { seen: seen(24 * 60 * MIN) }, true],
    ["this very moment", { seen: seen(0) }, false],
    ["a time in the future", { seen: seen(-60 * MIN) }, true],
    ["a stored time that is no number", { seen: "x" }, true],
    ["a later page of the visit", { visit: "1" }, false],
    ["a later page, long after", { visit: "1", seen: seen(24 * 60 * MIN) }, false],
    ["a reload", { type: "reload" }, false],
    ["back or forward", { type: "back_forward" }, false],
    ["a browser that does not say", { type: "" }, true],
    ["a hidden page", { hidden: true }, false],
    ["reduced motion", { calm: true }, false],
  ]) assert.equal(due({ ...first, ...v }), want, name);
});

test("when it plays in the app: every start from its icon, however short it was closed and whatever the phone kept", () => {
  for (const [name, v, want] of [
    ["the first ever", {}, true],
    ["closed this very moment", { seen: String(NOW) }, true],
    ["closed for ten seconds", { seen: String(NOW - 10_000) }, true],
    ["the last visit's mark is still there", { visit: "1", seen: String(NOW - 10_000) }, true],
    ["a browser that does not say", { type: "", visit: "1" }, true],
    ["a reload", { type: "reload" }, false],
    ["back or forward", { type: "back_forward" }, false],
    ["a hidden page", { hidden: true }, false],
    ["reduced motion", { calm: true }, false],
  ]) assert.equal(due({ ...first, launch: true, ...v }), want, name);
});

// A stand-in browser: a clock with timers, two stores, a document that takes nodes and listeners.
function browser({ session = {}, local = {}, type = "navigate", hidden = false, calm = false, blocked = "", search = "", referrer = "" } = {}) {
  const b = { now: 0, tick: 0, timers: new Map(), frames: new Map(), every: [], id: 0 };
  const target = (o = {}) => { const on = []; return Object.assign(o, { on,
    addEventListener: (t, f, opt) => on.push([t, f, opt]),
    removeEventListener: (t, f, opt) => { const i = on.findIndex((x) => x[0] === t && x[1] === f && x[2] === opt); if (i >= 0) on.splice(i, 1); },
    fire: (t, e = {}) => on.filter((x) => x[0] === t).forEach((x) => x[1]({ type: t, ...e })) }); };
  const node = (tag) => { const n = target({ tag, style: {}, attrs: {}, kids: [], parent: null, setAttribute: (k, v) => { n.attrs[k] = v; },
    appendChild: (k) => { n.kids.push(k); k.parent = n; }, remove: () => { if (n.parent) n.parent.kids.splice(n.parent.kids.indexOf(n), 1); n.parent = null; } }); return n; };
  const store = (name, data) => ({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { if (blocked === `${name} full`) throw new Error("full"); data[k] = v; }, removeItem: (k) => { delete data[k]; } });
  const doc = target({ hidden, referrer, readyState: "loading", currentScript: { nonce: "N" }, documentElement: node("html"), head: node("head"), createElement: node });
  const win = target({ document: doc, location: { search, origin: "https://zenith.example.com" }, matchMedia: () => ({ matches: calm }) });
  for (const [name, data] of [["sessionStorage", session], ["localStorage", local]]) Object.defineProperty(win, name, { get() { if (blocked === name) throw new Error("blocked"); return store(name, data); } });
  const run = (code) => new Function("window", "document", "performance", "localStorage", "sessionStorage", "Date", "setTimeout", "clearTimeout", "setInterval", "requestAnimationFrame", "cancelAnimationFrame", code)(
    win, doc, { now: () => (b.now += b.tick), getEntriesByType: () => (type === null ? [] : [{ type }]) }, { setItem: (...a) => win.localStorage.setItem(...a) }, { setItem: (...a) => win.sessionStorage.setItem(...a) }, { now: () => NOW + b.now },
    (f, ms, ...a) => { b.timers.set(++b.id, [b.now + ms, () => f(...a)]); return b.id; }, (id) => b.timers.delete(id), (f, ms) => b.every.push([f, ms]),
    (f) => { b.frames.set(++b.id, f); return b.id; }, (id) => b.frames.delete(id));
  const pass = (ms) => { const to = b.now + ms; for (;;) { const next = [...b.timers].filter(([, [at]]) => at <= to).sort((x, y) => x[1][0] - y[1][0])[0]; if (!next) break; b.timers.delete(next[0]); b.now = Math.max(b.now, next[1][0]); next[1][1](); } b.now = Math.max(b.now, to); };
  const nothing = () => {
    assert.deepEqual([doc.documentElement.kids.length, doc.head.kids.length, b.timers.size, b.frames.size, win.on.length, doc.on.length, "zenithOpening" in win], [0, 0, 0, 0, 0, 0, false]);
  };
  return { b, win, doc, session, local, run, pass, nothing, cover: () => doc.documentElement.kids[0], film: () => doc.head.kids[0] };
}

test("the head script: a black cover and the film with the page's nonce, only when it will play", () => {
  const w = browser();
  w.run(OPENING_SCRIPT);
  const c = w.cover();
  assert.equal(w.doc.documentElement.kids.length, 1);
  assert.deepEqual([c.tag, c.attrs, "tabIndex" in c], ["div", { "aria-hidden": "true" }, false]);
  assert.match(c.style.cssText, /^position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;background:#000;/);
  assert.deepEqual([w.film().tag, w.film().src, w.film().nonce], ["script", FILM_URL, "N"]);
  assert.deepEqual([w.session, w.local], [{}, {}], "it notes nothing: the page's script does, after it has read");
  for (const o of [{ session: { "zt:visit": "1" } }, { local: { "zt:seen": String(NOW - MIN) } }, { type: "reload" }, { type: "back_forward" }, { hidden: true }, { calm: true },
    { blocked: "sessionStorage" }, { blocked: "localStorage" }, { blocked: "sessionStorage full" }, { blocked: "localStorage full" }]) {
    const x = browser(o);
    x.run(OPENING_SCRIPT);
    x.nothing();
  }
});

test("the cover never stays: not begun in time, a file that fails, a hidden page, a page that is left", () => {
  assert.equal(START_MS, 1200);
  let w = browser();
  w.run(OPENING_SCRIPT); w.pass(START_MS - 1);
  assert.ok(w.cover());
  w.pass(1); w.nothing();
  for (const how of [(x) => x.film().onerror(), (x) => { x.doc.hidden = true; x.doc.fire("visibilitychange"); }, (x) => x.win.fire("pagehide"), (x) => x.win.zenithOpening.end()]) {
    w = browser(); w.run(OPENING_SCRIPT); w.pass(200); how(w); w.nothing();
  }
  // The film asks before it begins. A page too busy for its timers is over the limit all the same.
  w = browser(); w.run(OPENING_SCRIPT);
  let O = w.win.zenithOpening;
  w.b.now = START_MS + 1;
  assert.equal(O.begin(), false);
  w.nothing();
  assert.equal(O.begin(), false, "never late");
  w = browser(); w.run(OPENING_SCRIPT); O = w.win.zenithOpening;
  assert.equal(O.late(), false);
  w.b.now = START_MS + 1;
  assert.equal(O.late(), true, "asked before every step of the film's work");
  w.nothing();
  // Begun: the first limit is off, the last one holds, and the film is told to clear up.
  w = browser(); w.run(OPENING_SCRIPT); O = w.win.zenithOpening;
  let stopped = 0;
  assert.equal(WHOLE_MS, 2500, "a picture that stands still does not cover the page for longer");
  O.stop = () => { stopped++; throw new Error("whatever it does"); };
  w.pass(500);
  assert.equal(O.begin(), true);
  w.pass(FILM_SECONDS * 1000 + 500);
  assert.ok(w.cover());
  w.pass(WHOLE_MS); w.nothing();
  O.end();
  assert.equal(stopped, 1);
});

test("a tap, a click, the wheel or a key fades it out at once and reaches nothing under it", () => {
  assert.equal(FADE_MS, 160);
  const event = (o = {}) => { const e = { cancelable: true, did: [], preventDefault: () => e.did.push("no default"), stopPropagation: () => e.did.push("no further"), ...o }; return e; };
  for (const begun of [false, true]) for (const type of ["pointerdown", "touchstart", "mousedown", "click", "wheel", "keydown"]) {
    const w = browser(); w.run(OPENING_SCRIPT); w.pass(300);
    const O = w.win.zenithOpening;
    if (begun) assert.equal(O.begin(), true);
    const e = event({ key: "a" });
    if (type === "keydown") w.win.fire(type, e);
    else { assert.equal(w.cover().on.find((x) => x[0] === type)[2].passive, false, type); w.cover().fire(type, e); }
    assert.deepEqual(e.did, ["no default", "no further"], type);
    assert.deepEqual([w.cover().style.opacity, w.cover().style.transition], ["0", "opacity 160ms linear"]);
    if (!begun) assert.equal(O.begin(), false, "it does not begin in the fade");
    w.pass(FADE_MS - 1); assert.ok(w.cover());
    w.pass(1); w.nothing();
  }
  const w = browser(); w.run(OPENING_SCRIPT);
  const e = event({ key: "r", ctrlKey: true });
  w.win.fire("keydown", e);
  assert.deepEqual(e.did, [], "the browser's own shortcut still works");
  w.pass(FADE_MS); w.nothing();
});

test("every signed-in page notes the visit, and the time while it is on screen; a blocked store stops nothing", () => {
  let w = browser({ local: { "zt:seen": String(NOW + 60 * MIN) } });
  w.run(SEEN_SCRIPT);
  assert.deepEqual([w.session, w.local], [{ "zt:visit": "1" }, { "zt:seen": String(NOW) }], "a time in the future is put right");
  w.b.now = 5000; w.doc.hidden = true; w.doc.fire("visibilitychange");
  assert.equal(w.local["zt:seen"], String(NOW + 5000));
  w.b.now = 90_000; w.win.fire("pagehide");
  assert.equal(w.local["zt:seen"], String(NOW + 5000), "closed while hidden: it was not on screen");
  w.doc.hidden = false; w.win.fire("pagehide");
  assert.equal(w.local["zt:seen"], String(NOW + 90_000));
  // On screen for long: noted again every minute, but not while the page is hidden.
  assert.deepEqual(w.b.every.map((x) => x[1]), [NOTE_MS]);
  assert.equal(NOTE_MS, MIN);
  w.b.now = 61 * MIN; w.b.every[0][0]();
  assert.equal(w.local["zt:seen"], String(NOW + 61 * MIN));
  w.doc.hidden = true; w.b.now = 70 * MIN; w.b.every[0][0]();
  assert.equal(w.local["zt:seen"], String(NOW + 61 * MIN));
  w = browser({ hidden: true }); w.run(SEEN_SCRIPT);
  assert.deepEqual([w.session, w.local], [{ "zt:visit": "1" }, {}]);
  for (const blocked of ["sessionStorage", "localStorage"]) browser({ blocked }).run(SEEN_SCRIPT);
});

test("one visit after the other: a new start after ten seconds or half an hour has none, after an hour it has one, once", () => {
  const local = {}, plays = (session, now) => {
    const w = browser({ session, local }); w.b.now = now; w.run(OPENING_SCRIPT);
    const on = !!w.cover(); w.run(SEEN_SCRIPT); w.win.zenithOpening?.end(); w.b.now = now + 3000; w.doc.hidden = true; w.doc.fire("visibilitychange");
    return on;
  };
  const a = {}, b = {}, c = {}, d = {};
  assert.deepEqual([plays(a, 0), plays(a, 30 * MIN), plays(b, 30 * MIN + 13_000), plays(b, 95 * MIN), plays(c, 125 * MIN), plays(d, 200 * MIN), plays(d, 201 * MIN)], [true, false, false, false, false, true, false]);
});

test("the icon's start address plays it again each time, and a page of the app that comes back to that address does not", () => {
  const used = () => ({ session: { "zt:visit": "1" }, local: { "zt:seen": String(NOW - 5000) } }), here = "https://zenith.example.com/p/coverage?src=home";
  const plays = (o) => { const w = browser({ ...used(), ...o }); w.run(OPENING_SCRIPT); return !!w.cover(); };
  assert.equal(plays({ search: "?src=home" }), true);
  assert.equal(plays({ search: "?src=home", session: {} }), true);
  assert.equal(plays({ search: "?src=home", referrer: "android-app://com.example.launcher/" }), true, "a phone that names its launcher");
  for (const [name, o] of [["a form sent from the start page", { search: "?src=home", referrer: here }], ["a tab tap", { referrer: here }], ["another src", { search: "?src=homes" }], ["no src", { search: "?tab=latest" }],
    ["pulled down to reload", { search: "?src=home", type: "reload" }], ["back", { search: "?src=home", type: "back_forward" }], ["a store that is blocked", { search: "?src=home", blocked: "localStorage" }]]) assert.equal(plays(o), false, name);
  assert.equal(MANIFEST.start_url, "/p/coverage?src=home", "the address the icon opens");
});

const frozen = (name, fn) => test(name, async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const log = console.error;
  console.error = () => {};
  try { await fn(); } finally { console.error = log; mock.timers.reset(); }
});
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
async function drawn(extra = {}) {
  const s = lookSite(worker, extra), out = {};
  const put = async (name, r) => { const { status, text, headers } = await r, csp = headers.get("content-security-policy") || "", nonce = /'nonce-([^']+)'/.exec(csp)?.[1]; out[name] = { status, csp, nonce, raw: text, text: text.split(nonce).join("N").replace(UUID, "id").replace(/<p class="code">[^<]*/, "") }; };
  for (const [name, path] of Object.entries(s.pages)) await put(name, s.get(path));
  await put("coverage-home", s.get("/p/coverage?src=home"));
  await put("login", s.get("/p/login", { cookie: null }));
  await put("login-bad", s.post("/p/login", { cookie: null, form: { token: "x" } }));
  await put("not-allowed", s.post("/p/coverage", { form: {} }));
  await put("pair-code", s.post("/p/pair", { form: {} }));
  return out;
}
const HEAD = `<script nonce="N">${OPENING_SCRIPT}</script>`;

frozen("only Coverage carries the head script, every signed-in page notes the visit, and a sign-in or message page has neither", async () => {
  const on = await drawn({ LOOK: "on" }), off = await drawn({ LOOK: "on", OPENING: " Off " }), older = await drawn(), olderOff = await drawn({ OPENING: "off" }), olderOn = await drawn({ OPENING: "on" });
  let bare = 0;
  for (const [name, p] of Object.entries(on)) {
    const coverage = name.startsWith("coverage"), message = p.text.includes('<body class="bare"');
    bare += message;
    assert.equal(p.text.split(HEAD).length - 1, coverage ? 1 : 0, `${name}: the head script`);
    assert.equal(p.text.split(SEEN_SCRIPT).length - 1, message ? 0 : 1, `${name}: the visit`);
    assert.equal(p.text.split("zt:seen").length - 1, message ? 0 : coverage ? 2 : 1, name);
    if (coverage) {
      assert.ok(p.text.indexOf(HEAD) < p.text.indexOf("<style"), "before anything is drawn");
      assert.ok(p.text.indexOf(HEAD) > p.text.indexOf('<meta charset="utf-8">'));
      assert.ok(p.text.indexOf(HEAD) < p.text.indexOf(SEEN_SCRIPT), "it reads the old time first");
    }
    // Nothing else differs, and no page carries the film itself.
    assert.ok(p.text.replace(HEAD, "").replace(SEEN_SCRIPT, "") === off[name].text, `${name}: otherwise the same`);
    assert.ok(!p.text.includes("webgl2") && !p.text.includes("gl_Position"), name);
    assert.ok(!off[name].text.includes("zt:visit") && !off[name].text.includes("zt:seen") && !off[name].text.includes(FILM_PATH), `${name}: off`);
    assert.ok(older[name].text === olderOff[name].text && older[name].text === olderOn[name].text, `${name}: the older look, whatever OPENING says`);
    assert.ok(!older[name].text.includes("zt:visit") && !older[name].text.includes(FILM_PATH), `${name}: the older look`);
    // The security rule is the one before, and the page keeps it.
    assert.equal(p.csp, PORTAL_CSP(p.nonce), name);
    assert.match(p.csp, /script-src 'nonce-[^' ]+'; style-src 'nonce-[^' ]+';/);
    assert.doesNotMatch(p.text.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ""), /<[^>]*\sstyle=/, name);
  }
  assert.equal(bare, 4, "missing, both sign-in pages, not allowed");
});

test("the scripts hold no style attribute, no markup, and touch neither the page's scroll nor its size", () => {
  for (const code of [OPENING_SCRIPT, SEEN_SCRIPT, FILM_JS]) {
    assert.doesNotMatch(code, /style=|innerHTML|insertAdjacent|document\.write|<\/?[a-z]+>/);
    assert.doesNotMatch(code, /scrollTo|scrollBy|scrollIntoView|scrollTop|overflow|\.focus\(|transform/);
    assert.doesNotMatch(code, /https?:|\beval\b|new Function/);
  }
  assert.doesNotMatch(FILM_JS, /querySelector|getElement|\.body\b|documentElement/, "of the page the film knows nothing");
});

test("the film is a public file of its own under /s/, typed, kept as long as the icons, at an address that follows its text", async () => {
  assert.match(FILM_URL, /^\/s\/opening\.js\?v=[0-9a-f]{8}$/);
  const r = await pfetch(worker, {}, FILM_URL);
  assert.equal(r.status, 200);
  assert.equal(r.text, FILM_JS);
  assert.deepEqual(["content-type", "cache-control", "x-content-type-options", "cross-origin-resource-policy", "set-cookie"].map((k) => r.headers.get(k)),
    ["text/javascript; charset=utf-8", "public, max-age=604800, immutable", "nosniff", "same-origin", null]);
  const head = await pfetch(worker, {}, FILM_URL, { method: "HEAD" });
  assert.deepEqual([head.status, head.text], [200, ""]);
  assert.equal((await pfetch(worker, {}, FILM_PATH, { method: "POST" })).status, 405);
  for (const p of ["/s/opening", "/s/opening.js/", "/s/Opening.js", "/s/portal-opening.js"]) assert.equal((await pfetch(worker, {}, p)).status, 404, p);
  // Another text, another address.
  const src = readFileSync(new URL("../worker/src/portal-opening-film.js", import.meta.url), "utf8");
  const other = await import(`data:text/javascript,${encodeURIComponent(src.replace("W * .152", "W * .153"))}`);
  assert.notEqual(other.FILM_URL, FILM_URL);
});

test("the film: nothing starts once the opening is over, a browser that cannot draw it ends it at once, and it leaves no trace", () => {
  const run = (O, getContext) => {
    const did = [];
    const canvas = { style: {}, getContext, addEventListener: (t) => did.push(`+${t}`), removeEventListener: (t) => did.push(`-${t}`) };
    const later = () => did.push("timer");
    new Function("window", "document", "setTimeout", "clearTimeout", "cancelAnimationFrame", "requestAnimationFrame", FILM_JS)(
      { zenithOpening: O, removeEventListener: (t) => did.push(`-${t}`) }, { createElement: () => { did.push("canvas"); return canvas; } }, later, () => {}, () => {}, later);
    return did;
  };
  assert.deepEqual(run(undefined), []);
  for (const getContext of [() => null, () => { throw new Error("no"); }]) {
    let ended = 0;
    const O = { late: () => false, end: () => { ended++; O.stop(); } };
    assert.deepEqual(run(O, getContext), ["canvas", "+webglcontextlost", "-webglcontextlost", "-resize"]);
    assert.equal(ended, 1);
  }
  assert.equal(FILM_SECONDS, 1.08);
  assert.equal(SLOW_MS, 40, "a phone that saves power draws every 33 ms and keeps the full picture");
});

// The film's own text over a stand-in for the graphics: it keeps the size and the settings of every picture. What the shader draws
// with them is for a real browser.
const NAMES = [...FILM_JS.matchAll(/uniform \w+ ([\w,]+);/g)].flatMap((m) => m[1].split(","));
function filmed(o = {}) {
  const w = browser(), did = { lost: 0, calls: 0, waits: 0, measured: 0, pictures: [], canvas: null }, now = {};
  const known = { getProgramParameter: (_, k) => (k === "ACTIVE_UNIFORMS" ? NAMES.length : !o.fails || k !== o.fails), getActiveUniform: (_, i) => ({ name: NAMES[i] }), getUniformLocation: (_, k) => k,
    uniform1f: (k, v) => { now[k] = v; }, uniform2f: (k, ...v) => { now[k] = v; }, uniform3f: (k, ...v) => { now[k] = v; }, readPixels: () => did.waits++,
    getExtension: (k) => (k === "WEBGL_lose_context" ? { loseContext: () => did.lost++ } : {}), drawArrays: () => did.pictures.push({ ...now, points: did.canvas.width }) };
  const gl = new Proxy({}, { get: (_, k) => (k in known ? (...a) => { did.calls++; return known[k](...a); } : /^[A-Z0-9_]+$/.test(k) ? k : () => { did.calls++; return {}; }), set: () => true });
  const make = w.doc.createElement;
  w.doc.createElement = (tag) => { const n = make(tag); if (tag === "canvas") { did.canvas = n; n.getContext = () => gl; } return n; };
  Object.assign(w.win, { innerWidth: 400, innerHeight: 650, devicePixelRatio: 3 }, o.screen);
  w.run(OPENING_SCRIPT);
  w.cover().getBoundingClientRect = () => { did.measured++; return { width: w.win.innerWidth, height: w.win.innerHeight }; };
  Object.assign(w.win.zenithOpening, o.opening);
  w.b.tick = o.tick || 0;
  w.pass(50); w.run(FILM_JS);
  // One picture of the browser's, ms after the last.
  const picture = (ms = 16) => { w.pass(ms); const all = [...w.b.frames.values()]; w.b.frames.clear(); all.forEach((f) => f(w.b.now)); };
  const clean = () => { w.nothing(); assert.deepEqual([did.lost, did.canvas.on.length], [1, 0]); };
  const ready = () => { w.doc.readyState = "complete"; w.pass(100); return w; };
  const playing = () => !!w.cover()?.kids.includes(did.canvas) && w.cover().style.background === "none";
  const begun = () => { ready(); picture(); picture(); assert.ok(playing()); return x; };
  const x = { ...w, did, picture, clean, ready, begun, playing };
  return x;
}

test("the first picture is drawn at its full size and waited for under the black cover, and only then the clock starts", () => {
  const w = filmed();
  w.pass(300);
  assert.deepEqual([w.did.pictures.length, w.cover().kids.length], [0, 0], "it waits until the page is read");
  w.ready();
  const black = () => assert.deepEqual([w.did.pictures.length, w.did.waits, w.cover().kids.length, w.cover().style.background], [1, 1, 1, undefined]);
  black();
  assert.deepEqual([w.did.pictures[0].uRes, w.did.pictures[0].uPx, w.did.pictures[0].uVeil], [[800, 1300], 2, 1], "two points to a css pixel at most, and no window yet");
  w.picture(); black();
  w.picture(); assert.ok(w.playing(), "after two pictures of the browser's own the cover goes, with the first picture over the page");
  assert.equal(w.did.pictures.length, 1);
  w.picture(); assert.equal(w.did.pictures.length, 2);
  // Too late after all, or told no: the page is there.
  for (const o of [{}, { opening: { begin: () => false } }]) {
    const x = filmed(o); x.ready(); x.picture();
    if (!o.opening) x.b.now = START_MS + 1;
    x.picture(0);
    assert.equal(x.playing(), false); assert.equal(x.b.frames.size, 0);
    if (!o.opening) x.clean();
  }
});

test("a shader that cannot be made: the cover goes at once, and nothing was drawn", () => {
  const w = filmed({ fails: "LINK_STATUS" });
  w.pass(300); assert.ok(w.cover());
  w.ready(); assert.ok(w.b.now < START_MS);
  assert.equal(w.did.pictures.length, 0); w.clean();
});

test("the film: the hole draws in by a third, rests, and opens past the corners, and its middle becomes the window", () => {
  for (const screen of [{ innerWidth: 400, innerHeight: 800 }, { innerWidth: 1300, innerHeight: 850, devicePixelRatio: 1 }]) {
    const w = filmed({ screen }).begun(), from = w.b.now, measured = w.did.measured, P = [];
    let t = 0;
    while (w.cover()) { assert.equal(w.b.frames.size, 1); const n = w.did.pictures.length; w.picture(10); t += 10; if (w.did.pictures.length > n) P.push({ t, ...w.did.pictures.at(-1) }); }
    assert.ok(Math.abs(w.b.now - from - FILM_SECONDS * 1000) <= 10, `${w.b.now - from} ms`);
    assert.equal(w.did.measured, measured, "nothing is measured while it plays");
    w.clean();
    const at = (ms) => P.find((p) => p.t === ms), size = (ms) => at(ms).uH[2], { innerWidth: W, innerHeight: H } = screen;
    const big = Math.min(H * .085, W * .152);
    for (const p of P) assert.deepEqual(p.uH.slice(0, 2), [W / 2, H * .47], "it stays where it is");
    assert.ok(Math.abs(size(500) - big * 1.05) < 1e-9 && Math.abs(size(800) - big * 1.05 * .65) < 1e-9);
    for (let ms = 510; ms <= 800; ms += 10) assert.ok(size(ms) < size(ms - 10), `draws in at ${ms}`);
    assert.equal(size(810), size(800));
    assert.ok(size(830) > size(810) && size(830) < size(810) * 1.1, "it lets go from the size it rested at, without a jump");
    for (let ms = 840; ms <= 1070; ms += 10) assert.ok(size(ms) - size(ms - 10) > size(ms - 10) - size(ms - 20), `ever faster at ${ms}`);
    assert.ok(size(1070) * 2.598 > Math.hypot(W / 2, H * .53), "past the farthest corner");
    assert.deepEqual([at(500).uInc, at(800).uInc.toFixed(6)], [1.3, "0.200000"], "it turns to face the reader");
    assert.deepEqual([at(820).uVeil, at(1070).uVeil], [1, 0]);
    assert.ok(P.every((p, i) => !i || p.uVeil <= P[i - 1].uVeil), "the window only ever clears");
    // The page starts to show at 0.31 of the hole's last size, and shows in full from 0.46 on.
    const clears = P.filter((p) => p.t > 820).map((p) => [p.uH[2] / size(1070), p.uVeil]);
    for (const [open, veil] of clears) assert.ok(open <= .31 ? veil === 1 : open >= .46 ? veil === 0 : veil > 0 && veil < 1, `the window at ${open}: ${veil}`);
    assert.ok([[0, .31], [.31, .46], [.46, .7]].every(([a, b]) => clears.some(([open]) => open > a && open < b)), "seen before, during and after");
    assert.equal(P.at(-1).t, 1070, "and after the last light nothing is drawn");
  }
});

test("the film stopped at any moment is gone at once: in its preparation, half way, by a tap, on a device that stands still", () => {
  let w = filmed();
  w.pass(100); assert.equal(w.b.timers.size, 2, "the limit, and its next step");
  w.win.zenithOpening.end(); w.clean();
  w = filmed(); w.ready(); w.picture(); w.win.zenithOpening.end(); w.clean();
  w = filmed().begun();
  for (let i = 0; i < 30; i++) w.picture();
  assert.equal(w.did.pictures.length, 31); w.win.zenithOpening.end(); w.clean();
  w = filmed().begun();
  w.picture(); w.cover().fire("click", { preventDefault() {}, stopPropagation() {} });
  w.picture(80); assert.equal(w.did.pictures.length, 3, "it goes on under the fade"); assert.ok(w.cover());
  w.picture(80); w.clean();
  w = filmed().begun();
  w.picture(); w.pass(WHOLE_MS - 100); assert.ok(w.playing());
  w.pass(100); w.clean();
  w = filmed().begun();
  w.picture(); w.did.canvas.fire("webglcontextlost"); w.clean();
});

test("turning the phone or resizing: over at once while it plays, and before that the first picture is drawn again", () => {
  let w = filmed().begun();
  w.picture(); w.win.fire("resize"); assert.ok(w.playing(), "the event alone, with no change of size");
  Object.assign(w.win, { innerWidth: 650, innerHeight: 400 }); w.win.fire("resize"); w.clean();
  w = filmed(); w.ready(); w.picture();
  Object.assign(w.win, { innerWidth: 650, innerHeight: 400 }); w.picture();
  assert.deepEqual([w.playing(), w.did.pictures.length, w.did.pictures[1].uRes, w.did.pictures[1].uH.slice(0, 2)], [false, 2, [1300, 800], [325, 188]]);
  w.picture(); w.picture(); assert.ok(w.playing());
});

test("a hitch pauses the film, and only pictures that keep coming late take away points", () => {
  let w = filmed().begun();
  const from = w.b.now;
  w.picture(); w.picture(1000);
  while (w.cover()) w.picture();
  assert.ok(w.b.now - from > FILM_SECONDS * 1000 + 900, "nothing of it is skipped");
  const points = (ms) => { const x = filmed().begun(); while (x.cover()) x.picture(ms); return [...new Set(x.did.pictures.map((p) => p.points))]; };
  assert.deepEqual([points(8), points(16), points(33), points(39)], [[800], [800], [800], [800]]);
  assert.deepEqual(points(45), [800, 576, 415]);
  w = filmed().begun();
  for (let i = 0; i < 6; i++) w.picture(45);
  while (w.cover()) w.picture();
  assert.ok(w.did.pictures.every((p) => p.points === 800), "six late ones are not enough");
});

test("the work before the film is done in slices that stop once it is too late to begin", () => {
  // A clock that moves on with every look at it: a device far too slow for the tables.
  let w = filmed({ tick: 2 }); w.doc.readyState = "complete";
  const steps = []; let last = w.b.now;
  while (w.cover()) { const [id, [at, f]] = [...w.b.timers].sort((x, y) => x[1][0] - y[1][0])[0]; w.b.timers.delete(id); w.b.now = Math.max(w.b.now, at); f(); steps.push(w.b.now - last); last = w.b.now; }
  assert.ok(steps.length > 20 && Math.max(...steps) < 40, `${steps.length} steps, the longest ${Math.max(...steps)} ms`);
  assert.ok(w.b.now < START_MS + 40, `the cover is gone after ${w.b.now} ms`);
  assert.equal(w.did.pictures.length, 0); w.clean();
  // The page kept the timers waiting past the limit: the film's next step comes first, does nothing more and lifts the cover.
  w = filmed();
  w.b.now = START_MS + 1;
  const calls = w.did.calls, [id, [, f]] = [...w.b.timers].sort((x, y) => x[1][0] - y[1][0])[0];
  w.b.timers.delete(id); f();
  assert.equal(w.did.calls - calls, 1, "only the graphics are let go");
  w.clean();
});
