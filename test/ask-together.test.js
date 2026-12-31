// A message of several articles on the newer look's Add news page: one card, one view (worker/src/ask.js askPage look, portal-ask.js messageRow
// and messageTalk, portal-look-add.js messagePart). Everything is made up.
//   TG-1  one card per message: the headline and the two grades of its best article, and every grade in the order sent
//   TG-2  every address of the message opens all of it: what was sent once, each article in the order sent, shared words once, one "Check now"
//   TG-3  an address that names an article marks it, the first one too, and the page opens there; the message's card and a Send open it at its
//         start; a refused change stands at its article only
//   TG-4  each article's forms are its own, and no id is there twice
//   TG-5  an article that needs the reader, one that was cancelled and a website are all there, and the card says so
//   TG-6  the list's limit neither cuts a message nor shows fewer; two Sends with the same words stay two messages
//   TG-7  a corrected link stays in its message, in the place of the first one
//   TG-8  the page reads the database as often for five articles as for one
//   TG-9  the older look keeps its own page for each article
import test from "node:test";
import assert from "node:assert/strict";
import { world, web, page, send, change, NOW } from "./helpers/ask.js";
const { askPage } = await import("../worker/src/ask.js");
const { askView } = await import("../worker/src/portal-ask.js");
const { ADD_JS, ADD_STYLE } = await import("../worker/src/portal-look-add.js");

const TITLES = ["A made-up port orders forty cranes", "A made-up railway orders sixty robots", "A synthetic city buys ten drones", "Widget prices fall in a made-up quarter", "Example Harbor picks its synthetic terminal"];
const link = (n) => `https://s${n}.example.com/made-up/${n}`;
const net = (over = {}) => web({ ...Object.fromEntries(TITLES.map((og, i) => [link(i + 1), page({ og, body: `<p>${"The made-up body has synthetic words in it. ".repeat(20)}</p>` })])), ...over });
let sends = 0;
const say = (w, links, words = "They fit the crane story.", { now = NOW, over, ...more } = {}) => send(w.env, { kind: "miss", send_id: `t${++sends}`, message: `${links.join("\n")}\n${words}`, want_score: "85", ...more }, { net: net(over), now });
// Claude's grade on the article of one request.
function graded(w, id, score) {
  const [r] = w.rows("SELECT pipeline, item_id FROM ask_requests WHERE id = ?", id);
  w.grade(r.pipeline, r.item_id, score);
  w.env.DB.exec(`UPDATE ask_requests SET state = 'done', outcome = 'graded' WHERE id = ${id}`);
}
async function view(w, id = null, { look = true, form = null, now = NOW } = {}) {
  const out = await askView({ env: w.env, auth: { ok: true }, look, tickers: ["TST"], now, form, who: { actor: "app" }, url: new URL(`https://zenith.test/p/ask${id ? `?r=${id}` : ""}`), ask: { page: (o) => askPage(w.env, o) } });
  return String(out.body);
}
const plain = (s) => s.replace(/<[^>]*>/g, " ").replace(/&#39;|’/g, "'").replace(/\s+/g, " ").replace(/ ([,.])/g, "$1").trim();
const cards = (html) => [.../<section class="past"[^]*?<\/section>/.exec(html)[0].matchAll(/<li[^>]*><a [^>]*href="([^"]*)"[^]*?<\/li>/g)].map((m) => ({ href: m[1], text: plain(m[0]) }));
const parts = (html) => [...html.matchAll(/<section class="part( at)?"(?: aria-label="([^"]*)")?>([^]*?)<\/section>/g)].map((m) => ({ at: Boolean(m[1]), label: m[2], html: m[3], text: plain(m[3]) }));
const articles = (html) => parts(html).filter((p) => /^(Article|Earlier link)/.test(p.label));
const times = (s, x) => s.split(x).length - 1;

test("TG-1: one card for a message", async () => {
  const w = world(); await say(w, [1, 2, 3, 4, 5].map(link));
  let [card, ...others] = cards(await view(w));
  assert.equal(others.length, 0, "five articles, one card");
  assert.match(card.text, new RegExp(`${TITLES[0]}.*5 articles\\. Grade: normally by`));
  for (const [id, score] of [[1, 71], [2, 94], [3, 60]]) graded(w, id, score);
  [card] = cards(await view(w));
  assert.match(card.text, /^94 85 A made-up railway orders sixty robots /, "the best one's headline and its two grades");
  assert.ok(card.text.includes("5 articles: 71, 94, 60, two pending"), card.text);
  // A message of one says nothing of a number.
  const one = world(); await say(one, [link(1)]);
  assert.doesNotMatch(cards(await view(one))[0].text, /article/);
});

test("TG-2: the whole message in one view, from every address", async () => {
  const w = world(); await say(w, [link(3), link(1), link(2)]);
  for (const id of [1, 2, 3]) {
    const html = await view(w, id), its = articles(html), text = plain(html);
    assert.deepEqual(its.map((p) => p.label), [TITLES[2], TITLES[0], TITLES[1]].map((t, i) => `Article ${i + 1} of 3: ${t}`));
    for (const [i, p] of its.entries()) { assert.ok(p.text.startsWith(`${i + 1} of 3`)); assert.equal(times(p.html, '<article class="card'), 1); assert.match(p.html, /Change my grade/); assert.match(p.html, /Cancel this request/); }
    assert.equal(times(/<div class="sent"[^]*?(?=<div class="ans|<section class="part)/.exec(html)[0], 'class="chip"'), 3);
    assert.equal(times(text, "Zenith missed all three and is adding them now, with your 85."), 1);
    for (const words of ["Check now", "Nothing more to do. You can close this.", "For all three", "You said 85."]) assert.equal(times(text, words), 1, words);
    assert.ok(!text.includes("Also in this message") && !text.includes("Zenith missed this"));
    assert.equal(cards(html).length, 1);
    assert.match(html, /<h2>/); assert.doesNotMatch(html, /\sstyle="/);
  }
});

test("TG-3: the article that was named, and a refused change", async () => {
  const w = world(); await say(w, [link(1), link(2), link(3)]);
  // The first one too: on a phone the chips of a long message fill the screen above it.
  assert.deepEqual(parts(await view(w, 1)).map((p) => p.at), [true, false, false, false]);
  assert.deepEqual(parts(await view(w, 2)).map((p) => p.at), [false, true, false, false]);
  // The card opens the message at its start; folded, unfolded and checked again it keeps the address it was opened by.
  const [{ href }] = cards(await view(w));
  assert.equal(href, "/p/ask?r=1&amp;all=1");
  const whole = await view(w, "1&all=1");
  assert.deepEqual(parts(whole).map((p) => p.at), [false, false, false, false]);
  for (const [html, to] of [[whole, href], [await view(w, 1), "/p/ask?r=1"], [await view(w, 3), "/p/ask?r=3"]]) {
    assert.equal(/data-other="([^"]*)"/.exec(html)[1], to); assert.equal(/<a href="([^"]*)">Check now/.exec(html)[1], to);
  }
  assert.match(ADD_JS, /talk\.querySelector\("\.at"\)/);
  const refused = (id) => view(w, id, { form: { request: id, error: "Type the whole headline (three words or more).", body: { do: "add_to", request_id: String(id), title: "Two words" } } });
  for (const id of [1, 3]) {
    const html = await refused(id), its = parts(html);
    assert.deepEqual(its.filter((p) => p.html.includes('role="alert"')).map((p) => p.label), [`Article ${id} of 3: ${TITLES[id - 1]}`]);
    assert.deepEqual(its.filter((p) => p.at).map((p) => p.text.slice(0, 6)), [`${id} of 3`], "the page opens where it was refused");
    assert.equal(times(html, "Type the whole headline (three words or more)."), 1);
    assert.deepEqual(its.filter((p) => p.html.includes('value="Two words"')).map((p) => p.text.slice(0, 6)), [`${id} of 3`], "what was typed stands in its form alone");
  }
});

test("TG-4: forms and ids", async () => {
  const w = world(); await say(w, [1, 2, 3, 4, 5].map(link), undefined, { over: { [link(4)]: 403, [link(5)]: 404 } });
  // Two articles of the message on one stored article: its card is there twice.
  const [a] = w.rows("SELECT pipeline, item_id FROM ask_requests WHERE id = 1");
  w.env.DB.exec(`UPDATE ask_requests SET pipeline = '${a.pipeline}', item_id = ${a.item_id} WHERE id = 2`);
  const html = await view(w, 1), ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.filter((x, i) => ids.indexOf(x) !== i), []);
  for (const [i, p] of articles(html).entries()) {
    const to = [...p.html.matchAll(/name="request_id" value="(\d+)"/g)].map((m) => Number(m[1]));
    assert.ok(to.length && to.every((x) => x === i + 1), `${p.label}: ${to}`);
  }
  for (const m of html.matchAll(/\s(?:for|aria-controls|aria-labelledby|aria-describedby)="([^"]+)"/g)) assert.ok(ids.includes(m[1]), m[1]);
});

test("TG-5: articles in other states", async () => {
  const w = world(); await say(w, [link(1), link(2), "https://news.example.com/c/1", link(4)], undefined, { over: { "https://news.example.com/c/1": 404 } });
  graded(w, 1, 88); await change(w.env, 2, "cancel");
  const html = await view(w), [card] = cards(html);
  assert.match(card.text, /^Needs you .*4 articles: 88, one cancelled, one to complete, one pending/);
  assert.equal(cards(html).length, 1);
  assert.match(html, /<section class="needs"[^]*?href="\/p\/ask\?r=3"/);
  const its = articles(await view(w, 3));
  assert.deepEqual(its.map((p) => p.text.slice(0, 6)), ["1 of 4", "2 of 4", "3 of 4", "4 of 4"]);
  assert.match(its[1].text, /is cancelled/);
  assert.ok(its[2].at && /Headline/.test(its[2].text), "it asks for what is missing at that article");
});

test("TG-6: the limit, and two Sends with the same words", async () => {
  const w = world();
  for (let i = 0; i < 24; i++) await say(w, [1, 2, 3, 4, 5].map((n) => `https://m${i}.example.com/made-up/${n}`), "The same words.", { now: NOW + i * 1000, over: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`https://m${i}.example.com/made-up/${n}`, page({ og: `Synthetic story number ${i} of part ${n} here`, body: "<p>Made-up words.</p>" })])) });
  const late = NOW + 60_000, out = await askPage(w.env, { who: { actor: "app" }, now: late, look: true });
  assert.equal(out.messages.length, 20);
  assert.ok(out.messages.every((m) => m.length === 5), out.messages.map((m) => m.length).join());
  assert.equal(out.messages[0][0].id, 116, "the newest first, its articles in the order sent");
  assert.equal(cards(await view(w, null, { now: late })).length, 20);
  // An older message opens whole too.
  assert.equal(articles(await view(w, 3, { now: late })).length, 5);
  const v = world(); await say(v, [link(1), link(2)], "The same words."); await say(v, [link(1), link(2)], "The same words.", { now: NOW + 1 });
  assert.equal(cards(await view(v)).length, 2);
  assert.deepEqual((await askPage(v.env, { id: 4, who: { actor: "app" }, now: NOW + 1, look: true })).open.map((c) => c.request.id), [3, 4]);
});

test("TG-7: a corrected link", async () => {
  const w = world(); await say(w, [link(1), link(2), link(3)]);
  await change(w.env, 2, "add_to", { link: link(4) }, { net: net() });
  const [last] = w.rows("SELECT MAX(id) AS id FROM ask_requests");
  assert.equal(last.id, 4);
  for (const id of [1, 2, 4]) {
    const html = await view(w, id);
    assert.deepEqual(articles(html).map((p) => p.label), [`Article 1 of 3: ${TITLES[0]}`, `Article 2 of 3: ${TITLES[3]}`, `Earlier link: ${TITLES[1]}`, `Article 3 of 3: ${TITLES[2]}`]);
    assert.equal(cards(html).length, 1); assert.match(cards(html)[0].text, /3 articles/);
  }
  // Of a message of one it is not "1 of 1".
  const one = world(); await say(one, [link(1)]); await change(one.env, 1, "add_to", { link: link(2) }, { net: net() });
  assert.deepEqual(parts(await view(one, 2)).map((p) => p.label), [TITLES[1], `Earlier link: ${TITLES[0]}`]);
  assert.doesNotMatch(cards(await view(one, 2))[0].text, /articles/);
});

test("TG-8: a fixed number of reads", async () => {
  const count = async (n) => {
    const w = world(); await say(w, [1, 2, 3, 4, 5].slice(0, n).map(link));
    for (let i = 1; i <= n; i++) graded(w, i, 60 + i);
    const db = w.env.DB, prepare = db.prepare.bind(db); let seen = 0;
    db.prepare = (q) => { seen++; return prepare(q); };
    await askPage(w.env, { id: 1, who: { actor: "app" }, now: NOW, look: true });
    return seen;
  };
  assert.equal(await count(5), await count(1));
});

test("TG-9: the older look", async () => {
  const w = world(); await say(w, [link(1), link(2)]);
  const html = await view(w, 1, { look: false });
  assert.ok(plain(html).includes("Also in this message") && !html.includes('class="part'));
  const out = await askPage(w.env, { id: 1, who: { actor: "app" }, now: NOW });
  assert.deepEqual([out.recent.length, out.messages, out.open, out.current.together.map((r) => r.id)], [2, undefined, undefined, [2]]);
  assert.match(ADD_STYLE, /\.part\{/);
});
