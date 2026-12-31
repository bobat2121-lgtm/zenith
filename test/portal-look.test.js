// The newer look (switch LOOK, worker/src/look-mode.js, portal-look*.js). Off, every page is the older one byte for byte;
// on, only the drawing differs: the same items, order, counts, forms, addresses and statements. Made-up data only
// (helpers/look-site.js, example.com).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";
import { loadWorkerModule, iconsAsRecorded } from "./helpers/portal.js";
import { NOW, T1, lookSite } from "./helpers/look-site.js";

hookJsonImports();
const { worker } = await loadWorkerModule();
const { lookOn } = await import("../worker/src/look-mode.js");
const { page, PORTAL_CSP } = await import("../worker/src/portal-shell.js");
const { MARK } = await import("../worker/src/portal-icons.generated.js");
const { lookPage, pageFor, COUNTS_JS } = await import("../worker/src/portal-look.js");
const { html } = await import("../worker/src/portal-html.js");
const { COLORS, BASE_STYLE, LOOK_BG } = await import("../worker/src/portal-look-base.js");
const { DOTS_JS } = await import("../worker/src/portal-look-dots.js");
const { wideNetKeys } = await import("../worker/src/records.js");

const SRC = new URL("../worker/src/", import.meta.url);
const LOOK_FILES = readdirSync(SRC).filter((f) => /^portal-look.*\.js$/.test(f));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const same = (t) => t.replace(/nonce="[^"]*"/g, 'nonce="N"').replace(UUID, "id");
const frozen = (name, fn) => test(name, async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const log = console.error;
  console.error = () => {};
  try { await fn(); } finally { console.error = log; mock.timers.reset(); }
});
// Every page of a site, and the pages that are not a view: name -> { status, text }.
async function drawn(extra = {}) {
  const s = lookSite(worker, extra);
  const out = {};
  const put = async (name, r) => { const { status, text, headers } = await r; out[name] = { status, text: same(text), raw: text, csp: headers.get("content-security-policy") || "" }; };
  for (const [name, path] of Object.entries(s.pages)) await put(name, s.get(path));
  await put("login", s.get("/p/login", { cookie: null }));
  await put("login-bad", s.post("/p/login", { cookie: null, form: { token: "x" } }));
  await put("not-allowed", s.post("/p/coverage", { form: {} }));
  await put("not-saved", s.post("/p/api/feedback", { form: { item_id: "x", owner_score: "50", return: "/p/coverage" } }));
  await put("wide", s.get("/p/coverage?mode=latest&wide=low"));
  s.env.DB.db.exec("DROP TABLE portal_pairings");
  await put("error", s.post("/p/pair", { form: {} }));
  return out;
}
const markup = (t) => t.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<script[\s\S]*?<\/script>/g, "");

test("LOOK is on for exactly on, trimmed, in any case", () => {
  for (const v of ["on", "ON", " On ", "on\n"]) { assert.equal(lookOn({ LOOK: v }), true, JSON.stringify(v)); assert.equal(pageFor({ LOOK: v }), lookPage); }
  for (const env of [undefined, null, {}, { LOOK: "" }, { LOOK: "off" }, { LOOK: "yes" }, { LOOK: "1" }, { LOOK: "true" }, { LOOK: true }, { LOOK: "on." }]) {
    assert.equal(lookOn(env), false, JSON.stringify(env));
    assert.equal(pageFor(env), page);
  }
});

test("off: the older page template keeps its bytes", () => {
  const sha = (args) => createHash("sha256").update(iconsAsRecorded(page({ title: "T", body: html`<p>x</p>`, nonce: "N", now: NOW, ...args }))).digest("hex").slice(0, 16);
  assert.deepEqual([sha({ active: "coverage", mode: "session" }), sha({ bare: true }),
    sha({ active: "ask", mode: "session", earnings: true, remove: true, alerts: true, ask: true, recs: true }), sha({ active: "alerts", mode: "gate", alerts: true, alertsPage: true, ask: true, copy: "a99" })],
  ["10bed44d523eb3be", "424fcf3e7f39cf2b", "1baa9a5d1e4c58df", "87589f729309853a"]);
});

frozen("off: unset, off and anything else draw the same bytes on every page", async () => {
  const unset = await drawn();
  for (const LOOK of ["off", "yes"]) {
    const other = await drawn({ LOOK });
    for (const [name, r] of Object.entries(unset)) assert.ok(other[name].text === r.text && other[name].status === r.status, `${name} with LOOK=${LOOK}`);
  }
  for (const [name, r] of Object.entries(unset)) assert.ok(!r.text.includes('class="dots"') && !r.text.includes(LOOK_BG), name);
});

frozen("on: every page is in the new look, and carries only what the page's security rule allows", async () => {
  const on = await drawn({ LOOK: "on" });
  assert.equal(on.error.status, 500);
  for (const [name, r] of Object.entries(on)) {
    assert.ok(r.text.includes('<canvas class="dots" aria-hidden="true">'), `${name}: the ground`);
    assert.ok(r.text.includes(`content="${LOOK_BG}"`), `${name}: the bar colour`);
    const nonce = /script-src 'nonce-([^']+)'/.exec(r.csp)?.[1];
    assert.ok(nonce, `${name}: a nonce`);
    for (const [tag] of r.raw.matchAll(/<(?:style|script)\b[^>]*>/g)) assert.ok(tag.includes(`nonce="${nonce}"`), `${name}: ${tag}`);
    const m = markup(r.raw);
    assert.doesNotMatch(m, /<[^>]*\sstyle=/, `${name}: a style attribute`);
    assert.doesNotMatch(m, /<[^>]*\son[a-z]+=/, `${name}: a handler attribute`);
    assert.doesNotMatch(m, /class="(?:disc|corona|stars|sky)/, `${name}: the older ground`);
    assert.equal((m.match(/<span class="mark">/g) || []).length, 1, `${name}: one mark`);
    assert.equal((m.match(/<h1>/g) || []).length, 1, `${name}: one title`);
  }
});

// What a page shows and does, without how it is drawn: the main part's forms with their fields, its cards by id, their scores,
// and every address in it.
const all = (t, re) => [...t.matchAll(re)].map((m) => m[1]);
function facts(text) {
  const t = markup(text);
  const main = t.slice(t.indexOf("<main"), t.indexOf("</main>")).replace(/<(footer)[\s\S]*?<\/\1>/g, "");
  return {
    forms: all(main, /(<form\b[\s\S]*?<\/form>)/g).filter((f) => !f.includes("/p/logout")).map((f) => [/action="([^"]*)"/.exec(f)?.[1] ?? "", ...all(f, /name="([^"]*)"/g), ...all(f, /\svalue="([^"]*)"/g)].join("|")),
    cards: all(main, /<article class="card[^>]*?(?:data-id|id)="([^"]*)"/g),
    scores: all(main, /<form class="gp"[^>]*data-score="(\d*)"/g), // Claude's; a graded card of the newer look shows the owner's number
    grades: all(main, /You (\d+(?: \([^)]*\))?)<\/span>/g),
    links: [...new Set(all(main, /href="([^"]*)"/g))].filter((h) => h !== "/p/pair").sort(),
  };
}
frozen("on: the same items in the same order, with the same forms and addresses, on every page", async () => {
  const off = await drawn(), on = await drawn({ LOOK: "on" });
  let cards = 0;
  for (const name of Object.keys(off)) {
    assert.equal(on[name].status, off[name].status, name);
    const a = facts(off[name].text), b = facts(on[name].text);
    cards += a.cards.length;
    for (const k of Object.keys(a)) assert.deepEqual(b[k], a[k], `${name}: ${k}`);
  }
  assert.ok(cards > 40, `${cards} cards compared`);
});

frozen("on: not one database statement more, or another", async () => {
  const count = async (extra) => {
    const s = lookSite(worker, extra), seen = [], db = s.env.DB, prepare = db.prepare.bind(db);
    db.prepare = (q) => { seen.push(q); return prepare(q); };
    for (const path of Object.values(s.pages).filter((p) => p !== "/p/ask")) await s.get(path);
    const others = [...seen];
    seen.length = 0; await s.get("/p/ask");
    return { others, ask: seen.length };
  };
  const on = await count({ LOOK: "on" }), off = await count({});
  assert.deepEqual(on.others, off.others);
  assert.equal(on.ask, off.ask + 1, "Add news: one more, the other articles of its messages");
});

frozen("on: a card has one link to its article, the headline", async () => {
  const on = await drawn({ LOOK: "on" });
  let n = 0;
  for (const name of ["coverage", "coverage-latest", "aux", "aux-latest", "search-results", "today", "company", "competitors", "industry", "archive", "archive-aux", "item", "item-aux"]) {
    for (const card of all(markup(on[name].text), /(<article class="card(?! earn-card)[\s\S]*?<\/article>)/g)) {
      const out = all(card, /<a\b[^>]*href="(https:[^"]*)"/g);
      if (!out.length) continue;
      n++;
      assert.deepEqual(out, all(card, /<h3[^>]*><a\b[^>]*href="(https:[^"]*)"/g), `${name}: ${card.slice(0, 120)}`);
      assert.doesNotMatch(card, /Open the article|Ask Claude|Also reported/);
    }
  }
  assert.ok(n > 40, `${n} cards`);
});

const navOf = (t) => { const m = markup(t); return m.slice(m.indexOf('<nav class="tabs"'), m.indexOf("</nav>", m.indexOf('<nav class="tabs"'))); };
frozen("More holds Search, Earnings and Phone alerts and nothing else, on the phone and on the laptop", async () => {
  const s = lookSite(worker, { LOOK: "on" });
  const nav = navOf((await s.get("/p/coverage")).text);
  const three = ["/p/search", "/p/earnings", "/p/alerts"];
  assert.deepEqual(all(nav, /href="([^"]*)"/g), ["/p/coverage", "/p/aux", "/p/ask", ...three, ...three]);
  assert.match(nav, /<details class="more"><summary>/, "a sheet that opens without script");
  assert.match(nav, /<a href="\/p\/coverage" aria-current="page">/);
  for (const [path, href] of [["/p/search", "/p/search"], ["/p/earnings", "/p/earnings"], ["/p/alerts", "/p/alerts"]]) {
    const here = navOf((await s.get(path)).text);
    assert.match(here, /<summary aria-current="page">/, path);
    assert.equal(here.split(`<a href="${href}" aria-current="page">`).length, 3, path);
  }
  const few = lookSite(worker, { LOOK: "on", ASK: "off", EARNINGS: "off", PUSH_ENABLED: "0" });
  assert.deepEqual(all(navOf((await few.get("/p/coverage")).text), /href="([^"]*)"/g), ["/p/coverage", "/p/aux", "/p/search", "/p/search"]);
});

frozen("the way out is always there: at the foot of Phone alerts, or of every page while alerts are off", async () => {
  const s = lookSite(worker, { LOOK: "on" });
  const out = /<form method="post" action="\/p\/logout"><button type="submit">Sign out<\/button><\/form>/;
  const alerts = (await s.get("/p/alerts")).text;
  assert.match(alerts, out);
  assert.match(alerts, /<a href="\/p\/pair">Pair a device<\/a>/);
  for (const p of ["/p/coverage", "/p/search", "/p/today"]) assert.doesNotMatch((await s.get(p)).text, out, p);
  const quiet = lookSite(worker, { LOOK: "on", PUSH_ENABLED: "0" });
  for (const p of ["/p/coverage", "/p/search", "/p/today", "/p/ask"]) assert.match((await quiet.get(p)).text, out, p);
  const args = { title: "T", body: html`<p>x</p>`, nonce: "N", now: NOW, alerts: true, alertsPage: true };
  const copy = lookPage({ ...args, mode: "session", copy: "a99" });
  assert.match(copy, out);
  assert.doesNotMatch(copy, /\/p\/pair/, "a copy has no pairing page");
  assert.match(lookPage({ ...args, mode: "gate" }), /action="\/logout"[\s\S]*?href="\/account"/);
  assert.match(lookPage({ ...args, mode: "access" }), /Signed in through Access/);
});

test("the count beside the current list stands only while the whole list is on the page", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const s = lookSite(worker, { LOOK: "on" });
    const { text } = await s.get("/p/coverage");
    const cards = all(markup(text), /<article class="card[^>]*?id="([^"]*)"/g).filter((x) => !x.startsWith("earn-")).length;
    assert.match(text, new RegExp(`aria-current="page">For You<i>${cards}</i></a>`));
    assert.match(text, />Latest<\/a>/, "the other list's number is not known here");
  } finally { mock.timers.reset(); }
});

frozen("no count while more may exist: before Load more, at the most cards a page holds, and on the wide net's view", async () => {
  const s = lookSite(worker, { LOOK: "on" }), db = s.env.DB.db;
  const item = db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, role, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, attempts)
    VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0)`);
  const grade = db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, event_type, read_source, confidence, flags, dup_of, graded_at)
    VALUES (?, ?, 'syn-run', 'r-test', 'm', 72, 'digest', 'Synthetic.', NULL, 'order', 1, 0.8, '[]', NULL, ?)`);
  let n = 0;
  const more = (count, key, graded) => {
    for (const end = n + count; n < end;) {
      const at = new Date(NOW - 3_600_000 - ++n * 60_000).toISOString();
      const id = item.run(970_000 + n, key, T1, `https://news.example.com/n/${n}`, `Made-up story ${n} on ${n * 13} widgets`, at, at, at).lastInsertRowid;
      if (graded) db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(grade.run(id, T1, at).lastInsertRowid, id);
    }
  };
  const list = async (path) => {
    const t = markup((await s.get(path)).text), nav = /<nav class="modes"[\s\S]*?<\/nav>/.exec(t)[0];
    return [all(t, /<article class="card(?! earn-card)[^>]*?id="([^"]*)"/g).length, all(nav, /<i>(\d+)<\/i>/g).map(Number)];
  };
  more(50, "syn_press", true);
  assert.deepEqual(await list("/p/coverage"), [40, []], "more to come");
  const [cards, shown] = await list("/p/coverage?limit=80");
  assert.ok(cards > 50 && cards < 80);
  assert.deepEqual(shown, [cards], "the whole list");
  more(170, "syn_press", true);
  assert.deepEqual(await list("/p/coverage?limit=200"), [200, []], "the page holds no more, the list does");
  more(3, wideNetKeys()[0], false);
  assert.deepEqual(await list("/p/coverage?mode=latest&wide=low"), [3, []], "the wide net is not all of Latest");
});

test("Load more: the rail's numbers are counted again from the cards, and the list's own number follows the longer list", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const { text } = await lookSite(worker, { LOOK: "on" }).get("/p/coverage");
    // What the script looks for is what the page draws, and the older page's tile is not looked for.
    assert.match(text, /<aside class="rail"[^>]*><div class="sum"[^>]*><span class="z-lead"><b>\d+<\/b> Lead/);
    assert.ok(text.includes(COUNTS_JS) && !text.includes(".rail .kpis"));
    // After the new cards stand on the page, with the count a grade uses (portal-look-cards.test.js), in its reach.
    assert.ok(text.indexOf("col.insertBefore(D.adoptNode(n), pager)") < text.indexOf(COUNTS_JS));
    assert.match(text, /\n  var sums = function \(\) \{[\s\S]*?\n  \};\n  \(function \(\) \{\n  var smooth/);
  } finally { mock.timers.reset(); }
  const run = (page, next) => {
    const did = [];
    const node = (name, more = {}) => ({ name, replaceWith: (n) => did.push(`${name} -> ${n.name}`), appendChild: (n) => did.push(`${name} + ${n.name}`), querySelector: () => null, ...more });
    const doc = (set) => ({ querySelector: (s) => (set[s] ? node(set[s]) : null), adoptNode: (n) => n });
    new Function("D", "nd", "sums", COUNTS_JS)(doc(page), doc(next), () => did.push("counted"));
    return did;
  };
  const mode = ".modes [aria-current]", all = `${mode} i`;
  assert.deepEqual(run({ [mode]: "For You" }, {}), ["counted"], "more to come: no number beside the list");
  assert.deepEqual(run({ [mode]: "For You" }, { [all]: "74" }), ["counted", "For You + 74"], "the whole list");
  assert.deepEqual(run({}, {}), ["counted"], "a page without either");
});

frozen("each place in the bar has its own icon, with one part that is lit on the current one", async () => {
  const bar = /<nav class="tabs"[^]*?<\/nav>/.exec((await lookSite(worker, { LOOK: "on" }).get("/p/coverage")).text)[0];
  const icons = [...bar.matchAll(/<svg [^]*?<\/svg>(?=Coverage<|Auxiliary<|Add news<|More<)/g)].map((m) => m[0].slice(m[0].lastIndexOf("<svg ")));
  assert.equal(icons.length, 5, "three places, and More on the phone and on the laptop");
  assert.equal(new Set(icons).size, 4);
  for (const i of icons) assert.deepEqual([i.split('class="ac"').length - 1, i.includes('aria-hidden="true"')], [1, true], i);
  assert.match(bar, /aria-current="page"><svg [^]*?<\/svg>Coverage</);
  assert.ok(BASE_STYLE.includes(".tabs [aria-current] .ac{color:var(--tab)}"));
});

test("a jump to a card stops clear of the bar that stays over it", () => {
  assert.match(BASE_STYLE, /html:has\(\.modes\)\{scroll-padding:calc\(var\(--safe\) \+ var\(--bar\)/);
});

frozen("the lines a page hangs on a card stand in the card: Search's two and Today's (a company page's: holdings.test.js)", async () => {
  const s = lookSite(worker, { LOOK: "on", FULL_WHY: "on", LEDGER_TODAY: "links" }), db = s.env.DB.db;
  const cardOf = (t, id) => all(markup(t), /(<article class="card(?! earn-card)[\s\S]*?<\/article>)/g).find((c) => c.includes(`id="i${id}"`)) || "";
  const at = new Date(NOW - 3_600_000).toISOString(), add = (sql, ...a) => Number(db.prepare(sql).run(...a).lastInsertRowid);
  const id = add(`INSERT INTO items (nm_rowid, source_key, ticker, role, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, attempts)
    VALUES (990001, 'syn_press', ?, NULL, 'https://news.example.com/z/1', 'Testco paints a made-up lighthouse', ?, NULL, ?, 1, ?, 'pending', 0)`, T1, at, at, at);
  const g = add(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, event_type, read_source, confidence, flags, dup_of, graded_at)
    VALUES (?, ?, 'syn-run', 'r-test', 'm', 72, 'digest', ?, NULL, 'order', 1, 0.8, '[]', NULL, ?)`, id, T1, `Synthetic: ${"a long made-up reason ".repeat(20)}`, at);
  db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(g, id);
  // Search: the words that matched, and the way to a note that is cut there.
  const found = cardOf((await s.get("/p/search?q=lighthouse")).text, id);
  assert.match(found, /<p class="meta snip">Matched in the title: [^\n]*<mark>lighthouse<\/mark>/);
  assert.ok(found.includes(`<a href="/p/item?kind=coverage&amp;id=${id}">Full note on the item page</a>`));
  // Today: the way to the record.
  assert.ok(cardOf((await s.get("/p/today")).text, id).includes(`<a href="/p/item?kind=coverage&amp;id=${id}">Grade history for this item</a>`));
});

test("colours stand in one place, and every variable a part uses is defined", () => {
  const literal = /#[0-9a-fA-F]{3,8}\b(?!\))|rgba?\(|hsla?\(/;
  for (const f of LOOK_FILES) {
    const code = readFileSync(new URL(f, SRC), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n").replace(/"#[a-z][a-z-]*"/g, "");
    const body = f === "portal-look-base.js" ? code.slice(code.indexOf("const SIZES")) : code;
    assert.doesNotMatch(body, literal, f);
  }
  const style = lookPage({ title: "T", active: "ask", body: "", nonce: "N", ask: true, earnings: true }).match(/<style[^>]*>([\s\S]*?)<\/style>/)[1];
  const defined = new Set(all(style, /(--[a-z0-9-]+)\s*:/g));
  for (const v of new Set(all(style, /var\((--[a-z0-9-]+)[),]/g))) assert.ok(defined.has(v), v);
  assert.ok(BASE_STYLE.includes(COLORS));
  assert.doesNotMatch(style, /https?:|@import/, "nothing from outside");
  assert.match(style, /@media \(prefers-reduced-motion:reduce\)/);
});

test("the ground fades in below the phone's top strip: on a phone only, from the safe edge down, and nowhere in the older look", () => {
  const rule = /@media \(max-width:1119px\)\{\.dots\{--fade:([^;]*);-webkit-mask-image:var\(--fade\);mask-image:var\(--fade\)\}\}/.exec(BASE_STYLE);
  assert.equal(rule?.[1], "linear-gradient(to bottom,transparent var(--safe),var(--dot-veil) calc(var(--safe) + 40px),black calc(var(--safe) + 120px))");
  assert.match(COLORS, /--dot-veil:rgba\(0,0,0,\.35\)/);
  assert.match(BASE_STYLE, /--safe:env\(safe-area-inset-top,0px\)/, "0 where the phone has no such edge");
  assert.equal(BASE_STYLE.split("mask-image").length, 3, "the one rule: a laptop has no mask");
  const old = page({ title: "T", body: "", nonce: "N", now: NOW }), on = lookPage({ title: "T", body: "", nonce: "N", now: NOW });
  assert.ok(!old.includes("--fade"));
  for (const t of [old, on]) assert.ok(!t.includes("apple-mobile-web-app-status-bar-style"), "the phone draws its own strip");
});

test("the Ember mark turns beside the name on every page, signed in or not, and stands in the first paint; the older look has none", () => {
  const args = { title: "T", body: "", nonce: "N", now: NOW }, old = page(args) + page({ ...args, bare: true });
  assert.ok(!old.includes('<span class="mark">') && !old.includes("/s/mark-") && !old.includes(MARK.still.b64));
  const turn = `/s/mark-turn-120.webp?v=${MARK.turn.sha8}`, still = `/s/mark-still-120.png?v=${MARK.still.sha8}`;
  const box = `<span class="mark"><span><picture><source media="(prefers-reduced-motion: reduce)" srcset="${still}"><img src="${turn}" alt="" decoding="async" fetchpriority="low"></picture>`
    + `<img src="data:image/png;base64,${MARK.still.b64}" alt="" decoding="sync"></span></span><b>Zenith</b>`;
  for (const bare of [false, true]) {
    const t = lookPage({ ...args, bare });
    // The loop is linked, never carried: it loads once. The still picture is carried, so there is a mark with no request. The
    // loop has no width or height of its own here: with one it would hold the box while it loads, and the box would be empty.
    assert.equal(t.split(box).length, 2, "once");
    assert.ok(!t.includes(MARK.turn.b64.slice(0, 400)));
  }
  assert.match(PORTAL_CSP("N"), /img-src 'self' data:;/);
  // 40 px on a row 30 px high: the margin and the lowered line keep the words below where they were. The box shows the
  // second of three columns: the loop only at its full 40 px, which does not fit under the first one's 1 px, and the still one at any height
  // below that (none while it loads, a small box in a browser that draws a failed picture). The strip is out of the flow: in it, its change moved the whole page by a few px.
  assert.ok(BASE_STYLE.includes(`.mark{position:relative;overflow:hidden;width:40px;height:40px;margin:-5px 0;grid-row:span 2;align-self:center}
.mark span{position:absolute;top:0;left:-40px;width:120px;height:40px;display:flex;flex-flow:column wrap;align-content:flex-start}.mark span::before{content:"";height:1px}
.mark span::before,.mark img{display:block;flex:none;width:40px}.mark picture{flex:none}.mark span>img{height:40px}`));
  assert.match(BASE_STYLE, /\.brand\{[^}]*;vertical-align:-5px;/);
});

test("the mark's two files are pictures without metadata: a loop without end of 4.2 seconds, and its first picture, small enough for every page to carry", () => {
  const b = Buffer.from(MARK.turn.b64, "base64"), kinds = {};
  let ms = 0;
  for (let at = 12; at < b.length; at += 8 + b.readUInt32LE(at + 4) + (b.readUInt32LE(at + 4) & 1)) {
    const kind = b.toString("latin1", at, at + 4);
    kinds[kind] = (kinds[kind] || 0) + 1;
    if (kind === "ANMF") ms += b.readUIntLE(at + 20, 3);
    if (kind === "ANIM") assert.equal(b.readUInt16LE(at + 12), 0, "no end");
  }
  assert.deepEqual([MARK.turn.type, kinds, ms], ["image/webp", { VP8X: 1, ANIM: 1, ANMF: 60 }, 4200]);
  assert.deepEqual([b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1], [120, 120]);
  assert.ok(b.length < 210_000, `${b.length} bytes`);
  const p = Buffer.from(MARK.still.b64, "base64"), parts = [];
  for (let at = 8; at < p.length; at += 12 + p.readUInt32BE(at)) parts.push(p.toString("latin1", at + 4, at + 8));
  assert.deepEqual([MARK.still.type, parts], ["image/png", ["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]]);
  assert.deepEqual([p.readUInt32BE(16), p.readUInt32BE(20)], [120, 120]);
  assert.ok(p.length < 5000, `${p.length} bytes`);
});

// The ground, run against a stand-in page.
function ground({ hidden = false, calm = false, w = 390, h = 844, ratio = 3 } = {}) {
  const on = {}, timers = [];
  let rects = 0, clears = 0, id = 0;
  const ctx = { setTransform() {}, clearRect() { clears++; }, fillRect() { rects++; } };
  const canvas = { getContext: () => ctx };
  const D = { hidden, documentElement: {}, querySelector: () => canvas, addEventListener: (k, f) => { on[k] = f; } };
  const window = { innerWidth: w, innerHeight: h, devicePixelRatio: ratio, matchMedia: () => ({ matches: calm, addEventListener: (k, f) => { on.calm = f; } }), addEventListener: (k, f) => { on[k] = f; } };
  const box = { D, reduce: calm, window, Math, getComputedStyle: () => ({ getPropertyValue: () => " red " }),
    setTimeout: (f, ms) => { timers.push({ id: ++id, f, ms }); return id; }, clearTimeout: (n) => { const i = timers.findIndex((t) => t.id === n); if (i >= 0) timers.splice(i, 1); },
    requestAnimationFrame: (f) => { box.frame = f; return 1; }, cancelAnimationFrame: () => { box.frame = null; } };
  vm.runInNewContext(DOTS_JS, box);
  return { D, window, canvas, on, timers, box, counts: () => ({ rects, clears }) };
}
test("the ground: one picture at once, about 24 a second, none while hidden or with reduced motion", () => {
  const g = ground();
  assert.equal(g.canvas.width, 780, "two device pixels at most");
  assert.equal(g.counts().clears, 1);
  assert.ok(g.counts().rects > 200 && g.counts().rects < 3000, String(g.counts().rects));
  assert.equal(g.timers.length, 1);
  assert.ok(g.timers[0].ms >= 25 && g.timers[0].ms <= 41);
  g.timers.shift().f();
  g.box.frame(1000);
  assert.equal(g.counts().clears, 2);
  assert.equal(g.timers.length, 1, "the next one is asked for only after this one");
  g.D.hidden = true;
  g.on.visibilitychange();
  assert.equal(g.timers.length, 0, "nothing runs while hidden");
  g.D.hidden = false;
  g.on.visibilitychange();
  assert.equal(g.timers.length, 1);
  assert.equal(ground({ hidden: true }).timers.length, 0);
  const calm = ground({ calm: true });
  assert.deepEqual([calm.counts().clears, calm.timers.length], [1, 0], "one still picture");
  assert.ok(ground({ w: 1920, h: 1080, ratio: 1 }).counts().rects < 6000);
});
test("the ground: a phone's address bar coming and going does not draw it anew", () => {
  const g = ground({ calm: true });
  g.window.innerHeight -= 60;
  g.on.resize();
  g.timers.pop().f();
  assert.equal(g.counts().clears, 1);
  g.window.innerWidth = 844;
  g.on.resize();
  g.timers.pop().f();
  assert.equal(g.counts().clears, 2);
});
