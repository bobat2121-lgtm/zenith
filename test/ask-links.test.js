// Several links in one message (ask-message.js, ask-send.js askForm), and what each one's page answers. Everything is made up.
//   ML-1  which links are articles, whom the grade is for, and what is left as the reason
//   ML-2  each link is its own request with the shared reason and grade; the same form twice adds none
//   ML-3  a page that refuses to be read: its headline comes from its address, or a stored article with that headline answers it
//   ML-4  what Zenith answers when nothing can be read: that it had not collected it, why, and the stored news close to it
//   ML-5  refusals: over five links, a link that is not public, a text or a PDF beside several
//   ML-6  a slow first page leaves the others to the tick
//   ML-7  the page says it
//   ML-8  a link that is only compared with gets no grade, its page asks for one, and nothing is filed on it
//   ML-9  a website without an article is noted, in every form of it, and goes on with the link of an article
//   ML-10 where Zenith had it, its score and the grader's own sentence stand on the page
//   ML-12 another link than the one a request had is a request of its own: with the grade, and the first card stays, wherever its grade leads it
//   ML-13 two requests about one refused story: no endless reading, no text lost, each grade on its own article
//   ML-14 any order of sends, texts, corrected links, ticks and gradings: it ends, and nothing is lost or graded that was not meant
//   ML-11 a copy whose grader never ran never says that it is grading
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { world, web, page, file, send, change, tick, fileTick, NOW } from "./helpers/ask.js";
import { pdfBytes } from "./helpers/syn-docs.js";
const { readMessage, addressTitle } = await import("../worker/src/ask-message.js");
const { askPage, relatedTo, settleAsk } = await import("../worker/src/ask.js");
const { askView } = await import("../worker/src/portal-ask.js");

const DOC = "https://files.example.com/papers/HOW-A-MADE-UP-PORT-COULD-BUY-SYNTHETIC-CRANES-FROM-THE-S.Y.N.-GUILD.PDF";
const DOC2 = "https://files.example.com/papers/A-SYNTHETIC-GUIDE-TO-CHOOSING-PORT-CRANES.PDF";
const M = `${DOC}\nAre these two in already?\n\n${DOC2}\n\nThey fit the crane story.`;
const RELEASE = "Synthetic cranes: the made-up port guild publishes its guide";
const A = "https://paper.example.com/made-up-port", B = "https://paper.example.org/made-up-rail";
const story = (og) => page({ og, body: `<p>${"The made-up body has synthetic words about cranes in it. ".repeat(12)}</p>` });
const both = () => web({ [A]: story("A made-up port orders forty cranes"), [B]: story("A made-up railway orders sixty robots") });
const rows = (w) => w.rows("SELECT id, kind, url, title, ticker, why, want_score, read_state, item_id, outcome FROM ask_requests WHERE cancelled_at IS NULL ORDER BY id");
const added = (w) => w.rows("SELECT id, title, url, excerpt_status, entity_name, state FROM aux_items WHERE source_key = 'ask_added' ORDER BY id");
const shut = { net: web({ [DOC]: 403, [DOC2]: 403 }) };
const open = async (w, id) => (await askPage(w.env, { id, who: { actor: "app" }, now: NOW })).current;
// The page of a request as plain words, in both looks.
async function say(w, id, { look = true, idle = null, now = NOW } = {}) {
  const out = await askView({ env: w.env, auth: { ok: true }, look, idle, tickers: ["TST"], now, who: { actor: "app" }, url: new URL(`https://zenith.test/p/ask?r=${id}`), ask: { page: (o) => askPage(w.env, o) } });
  return { html: String(out.body), text: String(out.body).replace(/<[^>]+>/g, " ").replace(/&#39;|’/g, "'").replace(/\s+/g, " ").replace(/ ([,.])/g, "$1") };
}
const has = (text, ...list) => { for (const words of list) assert.ok(text.includes(words), `${words} | ${text}`); };

test("ML-1: the articles of a message, the grade and the reason", () => {
  const A1 = "https://example.com/story/1", B2 = "https://example.org/other-2", C3 = "https://example.net/third-3", S = "https://example.com";
  // [message, links (+ graded, - not, * a website), reason]
  for (const [message, links, reason] of [
    [A1, [`+${A1}`], ""], [`${A1}\n${B2}`, [`+${A1}`, `+${B2}`], ""], [`${A1} and ${B2}`, [`+${A1}`, `+${B2}`], ""], [`${A1}, ${B2}. First orders.`, [`+${A1}`, `+${B2}`], "First orders."],
    [M, [`+${DOC}`, `+${DOC2}`], "Are these two in already?\nThey fit the crane story."],
    [`1. ${A1}\n2) ${B2}\n- ${C3}\nAll good`, [`+${A1}`, `+${B2}`, `+${C3}`], "All good"],
    [`${A1}\n${A1}?utm_source=x\nGood`, [`+${A1}`], "Good"], [`It is ${A1}, yes ${A1}`, [`+${A1}`], "It is, yes"],
    // Compared with: no grade, and the sentence keeps the names of the sites.
    [`${A1} is worth 90, much better than ${B2}, which Zenith graded too high`, [`+${A1}`, `-${B2}`], "example.com is worth 90, much better than example.org, which Zenith graded too high"],
    [`Much better than ${B2}:\n${A1}`, [`-${B2}`, `+${A1}`], "Much better than example.org:"],
    [`${A1}\nBetter than ${B2} (or ${C3}).`, [`+${A1}`, `-${B2}`, `-${C3}`], "Better than example.org (or example.net)."],
    [`The order ${A1} beats ${B2}`, [`-${A1}`, `-${B2}`], "The order example.com beats example.org"],
    [`${A1} beats ${A1.replace("/1", "/old-2")}`, [`+${A1}`, `-${A1.replace("/1", "/old-2")}`], "example.com (1) beats example.com (old-2)"],
    [`example.com/story-1 before ${B2}`, ["+https://example.com/story-1", `-${B2}`], "example.com before example.org"],
    [`Android ${A1}\nand more ${B2}`, [`-${A1}`, `-${B2}`], "Android example.com\nand more example.org"],
    [`From ${S}, see ${B2}`, [`+${B2}`], `From ${S}, see`], [`Example.com/Testco deal ${A1} vs.it/that`, [`+${A1}`], "Example.com/Testco deal vs.it/that"],
    [`www.example.com/a-1 www.example.com/b-2`, ["+https://www.example.com/a-1", "+https://www.example.com/b-2"], ""],
    // In a row wherever it stands, when no other article is there; on a line of its own in brackets, in quotes, after an arrow.
    [`Grade 90 for these: ${A1}, ${B2}`, [`+${A1}`, `+${B2}`], "Grade 90 for these"], [`Both matter: ${A1} | ${B2}`, [`+${A1}`, `+${B2}`], "Both matter"],
    [`Worth 90: ${A1}\n${B2} was graded too high`, [`-${A1}`, `-${B2}`], "Worth 90: example.com\nexample.org was graded too high"], [`${A1}\nBetter than ${B2} and ${C3}`, [`+${A1}`, `-${B2}`, `-${C3}`], "Better than example.org and example.net"],
    [`<${A1}>\n<${B2}>`, [`+${A1}`, `+${B2}`], ""], [`"${A1}"\n→ ${B2}\nGood`, [`+${A1}`, `+${B2}`], "Good"],
    // Without http, on a line of its own: an article like any other.
    ["example.com/story-1\nexample.org/story-2\nBoth matter", ["+https://example.com/story-1", "+https://example.org/story-2"], "Both matter"], [`${A1}\nexample.org/story`, [`+${A1}`, "+https://example.org/story"], ""],
    [`${A1} example.org/other-2`, [`+${A1}`, "+https://example.org/other-2"], ""], [`${A1}\nNot example.org/other-2`, [`+${A1}`], "Not example.org/other-2"],
    // A ticker, a file and two run-together words are no websites, and stay in the reason.
    ...["TST.TO", "Thanks.Regards", "report.pdf"].map((line) => [`${A1}\n${line}`, [`+${A1}`], line]), ["TST.TO", [], "TST.TO"],
    ["No address and/or", [], "No address and/or"], [undefined, [], ""],
    // Websites.
    [S, [`*+${S}`], ""], ["example.com", ["*+https://example.com"], ""], ["Example.com", ["*+https://Example.com"], ""], ["www.example.com/", ["*+https://www.example.com/"], ""], ["www.example.com", ["*+https://www.example.com"], ""],
    ["example.com\nIt has port news.", ["*+https://example.com"], "It has port news."], [`${A1}\nexample.org`, [`+${A1}`, "*-https://example.org"], ""],
    ["Look at www.example.com, please", ["*+https://www.example.com"], "Look at, please"], ["Good.\nThanks", [], "Good.\nThanks"],
  ]) { const got = readMessage(message); assert.deepEqual([got.links.map((x) => `${x.site ? "*" : ""}${x.graded ? "+" : "-"}${x.link}`), got.reason], [links, reason], String(message)); }
  assert.deepEqual(["Please follow example.com, it is good", "Testco Inc.A first", "robots.And cranes", `example.com ${A1}`].map((m) => readMessage(m).named), ["https://example.com", null, null, null]);
  // What goes with a text or a PDF: the one article the grade is meant for.
  assert.deepEqual([`${A1}\nBetter than ${B2}`, `${A1}\n${B2}`, `The order ${A1} beats ${B2}`, A1].map((m) => { const { one } = readMessage(m); return one && [one.link.link, one.reason]; }), [[A1, `Better than ${B2}`], null, null, null]);
  // The names never make a message too long.
  const long = `${A1} beats ${B2} ${"r".repeat(465)}`;
  assert.equal(readMessage(long).reason, `beats ${"r".repeat(465)}`);
  assert.equal(addressTitle(DOC), "HOW A MADE UP PORT COULD BUY SYNTHETIC CRANES FROM THE S.Y.N. GUILD");
  assert.equal(addressTitle("https://example.com/news/robot-maker-raises-money-in-2027-1a2b3c4d"), "robot maker raises money in 2027");
  for (const no of ["https://example.com/news/article-916860", "https://example.com/made-up-port", "https://example.com/", "https://example.com/a/7301-11-22-33-44", "nothing"]) assert.equal(addressTitle(no), "", no);
});

test("ML-2: each link is its own request", async () => {
  const w = world(), net = both(), body = { kind: "miss", send_id: "s", message: `${A}\n${B}\nFirst orders.`, want_score: "81" };
  const a = await send(w.env, { ...body }, { net });
  assert.deepEqual([a.status, a.request.id, a.requests], [200, 1, [1, 2]]);
  assert.deepEqual(rows(w).map((r) => [r.kind, r.url, r.title, r.why, r.want_score, r.outcome]), [["miss", A, "A made-up port orders forty cranes", "First orders.", 81, "added"], ["miss", B, "A made-up railway orders sixty robots", "First orders.", 81, "added"]]);
  assert.equal(new Set(rows(w).map((r) => r.item_id)).size, 2);
  await send(w.env, { ...body }, { net });
  assert.equal(rows(w).length, 2, "the same form twice adds none");
  assert.deepEqual((await open(w, 1)).together.map((r) => r.id), [2]);
  // Five of them, and another message is no part of this one.
  const five = world(), many = Array.from({ length: 5 }, (_, i) => `https://paper.example.com/story-${i}`), net5 = web(Object.fromEntries(many.map((u, i) => [u, story(`Synthetic story number ${i} about cranes`)])));
  await send(five.env, { kind: "miss", send_id: "a", message: many.join("\n") }, { net: net5 }); await send(five.env, { kind: "miss", send_id: "b", message: B }, { net: both() });
  assert.deepEqual([rows(five).map((r) => r.outcome), (await open(five, 3)).together.map((r) => r.id)], [Array(6).fill("added"), [1, 2, 4, 5]]);
});

test("ML-3: a page that refuses", async () => {
  const w = world({ ASK_EXAMPLES: "file" }), id = w.cov("https://news.example.com/cranes/1", RELEASE); w.grade("coverage", id, 58);
  await send(w.env, { kind: "miss", send_id: "s", message: M, want_score: "81" }, shut);
  assert.deepEqual(rows(w).map((r) => [r.kind, r.read_state, r.title, r.want_score]), [["miss", "ok", null, 81], ["miss", "ok", null, 81]]);
  assert.deepEqual(added(w).map((x) => x.title), [addressTitle(DOC), addressTitle(DOC2)], "the article has the address's words, the request none");
  for (const n of [1, 2]) {
    const cur = await open(w, n);
    assert.deepEqual([cur.asked.outcome, cur.refused.address, cur.near.map((x) => [x.title, x.score])], ["not_collected", true, [[RELEASE, 58]]]);
  }
  // Collected from another site under that headline: that article answers, and "Not the same article" stays possible.
  const v = world(), had = v.cov("https://other.example.com/x", "How a Made-up Port Could Buy Synthetic Cranes From the S.Y.N. Guild"); v.grade("coverage", had, 61);
  await send(v.env, { kind: "miss", send_id: "s", message: DOC }, shut);
  assert.deepEqual([rows(v)[0].item_id, (await open(v, 1)).asked.by], [had, "title"]);
  // A page that is gone is no refusal.
  const g = world(); await send(g.env, { kind: "miss", send_id: "s", message: DOC }, { net: web({ [DOC]: 404 }) });
  assert.deepEqual([rows(g)[0].read_state, (await open(g, 1)).needs], ["needs_text", "no_access"]);
  // The text pasted later takes the refusal off the page.
  await change(w.env, 1, "add_to", { text: "The made-up page has synthetic words about a crane guild in it. ".repeat(12) }, shut);
  assert.deepEqual((await open(w, 1)).refused, {});
});

test("ML-3: the words of an address give way to every better headline", async () => {
  const D = "https://shut.example.com/news/made-up-robots-win-a-large-synthetic-order", GUESS = "made up robots win a large synthetic order", SAYS = "so its headline is taken from its address";
  const refusedOne = async (extra) => { const w = world(extra); await send(w.env, { kind: "miss", send_id: "s", message: D, want_score: "80" }, { net: web({ [D]: 403 }) }); assert.equal(added(w)[0].title, GUESS); return w; };
  const now = (w) => added(w).map((x) => [x.title, x.url, x.excerpt_status]);
  // The article's text has its own.
  const t = await refusedOne(); has((await say(t, 1)).text, SAYS);
  await change(t.env, 1, "add_to", { text: `Made-up maker cancels its robot order\n${"The made-up text goes on about cranes. ".repeat(30)}` }, { net: web({ [D]: 403 }) });
  assert.deepEqual(now(t), [["Made-up maker cancels its robot order", D, "ok"]]);
  // A page that opens later brings its own.
  const o = await refusedOne(); await change(o.env, 1, "add_to", { text: "Too short." }, { net: web({ [D]: story("Made-up robots win their largest order") }) });
  assert.deepEqual(now(o), [["Made-up robots win their largest order", D, "ok"]]);
  assert.deepEqual((await open(o, 1)).refused, {});
  // A headline typed by hand is not the address's.
  const n = await refusedOne(); await change(n.env, 1, "add_to", { title: "Synthetic maker names its new crane chief" }, { net: web({ [D]: 403 }) });
  assert.deepEqual([now(n)[0][0], rows(n)[0].title], ["Synthetic maker names its new crane chief", "Synthetic maker names its new crane chief"]);
  const said = (await say(n, 1)).text; has(said, "shut.example.com did not let Zenith open the page."); assert.ok(!said.includes(SAYS));
});

// --- ML-12, ML-13 -----------------------------------------------------------------------------------
const D = "https://shut.example.com/news/made-up-robots-win-a-large-synthetic-order", E = "https://closed.example.org/a/made-up-robots-win-a-large-synthetic-order", GUESS = "made up robots win a large synthetic order";
const cards = (w) => added(w).map((x) => [x.title, x.url, x.excerpt_status]), OLD = [GUESS, D, "skipped_ask"], PORT = ["A made-up port orders forty cranes", A, "ok"];
const goOn = " goes on in made-up words about the order. ".repeat(20), closed = (more = {}) => web({ [D]: 403, [E]: 403, [A]: story(PORT[0]), ...more });
const sendD = (w, grade, link = D, more = {}) => send(w.env, { kind: "miss", send_id: `${Math.random()}`, message: link, ...(grade ? { want_score: String(grade) } : {}), ...more }, { net: closed() });
const correct = (w, id, body, net = closed()) => change(w.env, id, "add_to", body, { net });

test("ML-12: another link is another article", async () => {
  // A request of its own, with the grade. The first card stays as it was, without it.
  const w = world({ OWNER_GRADES: "on", ASK_EXAMPLES: "file" }), net = closed(); await sendD(w, 80); w.env.DB.exec("UPDATE aux_items SET excerpt = 'The made-up body.'"); w.grade("aux", 1, 40); await settleAsk(w.env, NOW); await fileTick(w.env, { now: NOW + 60_000 });
  const a = await correct(w, 1, { link: A }, net);
  assert.deepEqual([a.request.id, cards(w), added(w).map((x) => x.entity_name), net.calls], [2, [OLD, PORT], ["shut.example.com", "paper.example.com"], [A]]);
  assert.deepEqual(rows(w).map((r) => [r.id, r.url, r.want_score, r.outcome, r.item_id]), [[2, A, 80, "added", 2]]);
  assert.equal(w.rows("SELECT feedback_id FROM label_removals WHERE item_id = 1").length, 1, "the grade that was filed on the first one is taken back");
  for (const look of [true, false]) {
    const { text } = await say(w, 2, { look }); has(text, "Zenith missed this and is adding it now, with your 80.", "The article of your earlier link stays an ordinary card.", ...(look ? ["Earlier link"] : ["Another link", "It goes on as z-R2."])); assert.doesNotMatch(text, /did not let Zenith open|came along/);
    has((await say(w, 1, { look })).text, "z-R1 goes on as z-R2.", "You gave another link. The article of this one stays an ordinary card, without your grade.", ...(look ? [] : ["Open z-R2"]));
  }
  const again = await correct(w, 1, { link: B }); assert.deepEqual([again.status, again.error], [409, "you gave another link, so this goes on as z-R2"]);
  // Back to the first link: its own card again, found by its address, with the grade and any text.
  w.env.DB.exec("UPDATE aux_items SET excerpt = NULL WHERE id = 1");
  await correct(w, 2, { link: D, text: `Another made-up headline of it\n${goOn}` });
  assert.deepEqual([rows(w).map((r) => [r.id, r.item_id, r.want_score]), cards(w)], [[[3, 1, 80]], [["Another made-up headline of it", D, "ok"], PORT]]);
  // It refuses too: it is named, with its own words; then its text. The same link with other codes is no other link.
  const F = "https://closed.example.org/a/synthetic-cranes-arrive-at-the-made-up-port", r = world(), shutF = closed({ [F]: 403 }); await sendD(r, 80); await correct(r, 1, { link: F }, shutF);
  assert.deepEqual(cards(r), [OLD, ["synthetic cranes arrive at the made up port", F, "skipped_ask"]]);
  has((await say(r, 2)).text, "closed.example.org did not let Zenith open the page, so its headline is taken from its address");
  await correct(r, 2, { link: `${F}?utm_source=x`, text: `Forty synthetic cranes reach the port\n${goOn}` }, shutF);
  assert.deepEqual([cards(r), rows(r).map((x) => x.id)], [[OLD, ["Forty synthetic cranes reach the port", F, "ok"]], [2]]);
  // Also when the first link was read. A text goes along, and the page says so until another one comes; so does a headline that was typed, then or later.
  const p = world(); await send(p.env, { kind: "miss", send_id: "s", message: B, want_score: "80" }, { net: both() }); await correct(p, 1, { link: A }, both());
  assert.deepEqual([rows(p)[0].title, rows(p)[0].item_id, cards(p).map((x) => x[1])], [PORT[0], 2, [B, A]]);
  const t = world(), CAME = "The text you sent came along. If it belongs to your earlier link, paste the right one."; await sendD(t, 80); await correct(t, 1, { text: `Made-up maker names its crane chief\n${goOn}` }); await correct(t, 1, { link: A });
  assert.deepEqual([rows(t)[0].item_id, cards(t)], [2, [["Made-up maker names its crane chief", D, "ok"], ["Made-up maker names its crane chief", A, "ok"]]]);
  has((await say(t, 2)).text, CAME); await correct(t, 2, { text: `A made-up port orders forty cranes\n${goOn}` }); assert.ok(!(await say(t, 2)).text.includes(CAME));
  for (const typed of ["later", "first"]) {
    const h = world(), CHIEF = "Made-up maker names its crane chief"; await sendD(h, 80, D, typed === "first" ? { title: CHIEF } : {}); if (typed === "later") await correct(h, 1, { title: CHIEF }); await correct(h, 1, { link: "https://closed.example.org/7301" }, closed({ "https://closed.example.org/7301": 403 }));
    assert.deepEqual([rows(h)[0].item_id, cards(h)[1]], [2, [CHIEF, "https://closed.example.org/7301", "skipped_ask"]], typed);
  }
  // With another company in the same form: the new article goes there, and the first one stays where it was.
  const c = world(); await sendD(c, 80); await correct(c, 1, { link: A, ticker: "TST" });
  assert.deepEqual([cards(c), c.rows("SELECT ticker, title, url FROM items")], [[OLD], [{ ticker: "TST", title: PORT[0], url: A }]]);
  // An article Zenith has, at that address or under that headline from another site: the grade goes on with it.
  for (const at of [A, "https://wire.example.com/ports/1"]) {
    const z = world(), id = z.cov(at, PORT[0]); z.grade("coverage", id, 61); await sendD(z, 80); await correct(z, 1, { link: A });
    assert.deepEqual([rows(z).map((x) => [x.id, x.item_id, x.kind, x.want_score]), cards(z)], [[[2, id, "find", 80]], [OLD]]);
    has((await say(z, 2)).text, "Zenith had this", "graded 61.");
  }
  // Collected, and in no list yet: it is waited for, and no second card is made. From there to another link: the headline of the one that is waited for stays behind.
  const n = world(); await sendD(n, 80); n.cursors(0); n.news(A, PORT[0]); await correct(n, 1, { link: A });
  assert.deepEqual([rows(n)[0].outcome, rows(n)[0].item_id, cards(n)], ["waiting", null, [OLD]]);
  await correct(n, 2, { link: B }, both()); await tick(n.env, { net: both() });
  assert.deepEqual([rows(n).map((x) => [x.id, x.title, x.url, x.want_score]), cards(n).length], [[[3, "A made-up railway orders sixty robots", B, 80]], 2]);
  assert.ok(!(await say(n, 3)).text.includes("The article of your earlier link"), "the one before had no card");
  // It cannot be read and says nothing of itself: the request asks, and keeps its grade. It has no article, so the next link goes on with it, and with a company that was chosen.
  const q = world(), G = "https://closed.example.org/7301"; await sendD(q, 80); await correct(q, 1, { link: G }, closed({ [G]: 403 }));
  assert.deepEqual([rows(q).map((x) => [x.id, x.read_state, x.item_id, x.want_score]), cards(q)], [[[2, "needs_text", null, 80]], [OLD]]);
  await correct(q, 2, { ticker: "TST" }); await correct(q, 2, { link: A });
  assert.deepEqual([rows(q).map((x) => [x.id, x.ticker, x.want_score]), q.rows("SELECT ticker, url FROM items")], [[[2, "TST", 80]], [{ ticker: "TST", url: A }]]);
  // A website is no article; and while the first link is still being read nothing moves.
  assert.equal((await correct(q, 2, { link: "example.com" })).status, 400);
  q.env.DB.exec("UPDATE ask_requests SET read_state = 'reading' WHERE id = 2"); assert.equal((await correct(q, 2, { link: B })).status, 409);
  // The same form twice at the same moment is one request.
  const d = world(); await sendD(d, 80); const twice = await Promise.all([correct(d, 1, { link: A }), correct(d, 1, { link: A })]);
  assert.deepEqual([twice.map((x) => [x.status, x.request.id]), rows(d).length, cards(d)], [[[200, 2], [200, 2]], 1, [OLD, PORT]]);
  // A PDF goes along with its text, and a new one takes its place. No headline leads back to a card that was left.
  const f = world(), pdf = (first, name) => file(pdfBytes([[first, ...Array(12).fill("The made-up port gave synthetic figures for its order of cranes.")]]), name);
  await sendD(f, 80, D, { pdf: pdf("Made-up maker prints its crane order", "one.pdf") }); await correct(f, 1, { link: E });
  assert.deepEqual([cards(f), rows(f)[0].item_id, f.rows("SELECT text_origin FROM ask_requests WHERE id = 2")[0].text_origin], [[D, E].map((u) => ["Made-up maker prints its crane order", u, "ok"]), 2, "pdf"]);
  await correct(f, 2, { link: A, pdf: pdf("Forty cranes in a made-up print", "two.pdf") });
  assert.equal(cards(f)[2][0], "Forty cranes in a made-up print"); has((await say(f, 3)).text, "the PDF two.pdf");
});

test("ML-12: the first card, and the search for more like it", async () => {
  // The grader says that the first story is about a covered company: it moves to Coverage like any other, whether its link was read or refused. The request that went on keeps its own article and grade.
  for (const net of [closed(), closed({ [D]: story("Made-up robots win a large synthetic order") })]) for (const early of [true, false]) {
    const w = world({ OWNER_GRADES: "on", ASK_EXAMPLES: "file", ROUTE_NAMED: "on" }); await send(w.env, { kind: "miss", send_id: "s", message: D, want_score: "80" }, { net });
    if (early) w.grade("aux", 1, null, { as: "covered", covered: "TST" });
    await correct(w, 1, { link: A }, net);
    if (!early) w.grade("aux", 1, null, { as: "covered", covered: "TST" });
    for (let i = 1; i < 4; i++) { await settleAsk(w.env, NOW + i * 60_000); await tick(w.env, { net, now: NOW + i * 300_000 }); }
    assert.deepEqual(w.rows("SELECT ticker, url, state FROM items"), [{ ticker: "TST", url: D, state: "pending" }], "once");
    assert.deepEqual(rows(w).map((r) => [r.id, r.url, r.want_score, r.item_id]), [[2, A, 80, 2]]);
    w.grade("coverage", 1, 85); w.grade("aux", 2, 50); await settleAsk(w.env, NOW + 3_600_000); await fileTick(w.env, { now: NOW + 3_660_000 });
    assert.deepEqual([w.rows("SELECT id FROM feedback"), w.rows("SELECT item_id, owner_score FROM aux_feedback")], [[], [{ item_id: 2, owner_score: 80 }]]);
    // No headline leads back to it there either.
    await correct(w, 2, { link: E }, net); assert.equal(rows(w)[0].item_id, 3);
  }
  // Also when the analyst had put it on Auxiliary before: the same Coverage row comes back.
  const m = world(); await sendD(m, 80); await correct(m, 1, { ticker: "TST" }); await correct(m, 1, { ticker: "other" }); await correct(m, 1, { link: A });
  m.grade("aux", 1, null, { as: "covered", covered: "TSU" }); await settleAsk(m.env, NOW); assert.deepEqual(m.rows("SELECT ticker, url, state FROM items"), [{ ticker: "TSU", url: D, state: "pending" }]);
  // Not the article a headline had led to, and its own one is about a covered company too: both move, and no headline leads to either of them again, whichever row has it.
  const j = world(), TEXT = `Made-up robots win a large synthetic order\n${goOn}`, H = "https://closed.example.org/7301", netH = closed({ [H]: 403 }); await sendD(j, 80); await sendD(j, 30, E, { input: TEXT }); assert.equal(rows(j)[1].item_id, 1);
  j.grade("aux", 1, null, { as: "covered", covered: "TST" }); await settleAsk(j.env, NOW); await change(j.env, 2, "not_same", {}, { net: netH });
  j.grade("aux", 2, null, { as: "covered", covered: "TST" }); await correct(j, 2, { link: H }, netH); await settleAsk(j.env, NOW);
  assert.deepEqual([j.rows("SELECT url FROM items ORDER BY id").map((x) => x.url), rows(j).map((r) => [r.url, r.want_score]), added(j).at(-1).url], [[D, E], [[D, 80], [H, 30]], H]);
  // A shared card whose text goes with the request that brought it is graded again: also then it moves.
  const s = world({ OWNER_GRADES: "on" }); await sendD(s, 80); await sendD(s, 30, E); await correct(s, 2, { text: `Made-up robots win an order\n${goOn}` }); s.grade("aux", 1, 50); await settleAsk(s.env, NOW);
  await correct(s, 2, { link: A }); assert.deepEqual([cards(s)[0], added(s)[0].state], [OLD, "pending"]);
  s.grade("aux", 1, null, { as: "covered", covered: "TST" }); await settleAsk(s.env, NOW + 60_000); assert.deepEqual(s.rows("SELECT url FROM items").map((x) => x.url), [D]);
  // The search starts again for the new article. Another request about the first one keeps its wish; one whose search brings stories keeps its link.
  const x = world({ ASK_EXTEND: "on" }), wish = { keep_finding: "1" }; await sendD(x, 80, D, wish); await sendD(x, 70, D, wish); await tick(x.env, { net: closed() });
  const searches = () => x.rows("SELECT request_id AS r, state FROM ask_extend ORDER BY request_id").map((q) => [q.r, q.state]); assert.deepEqual(searches(), [[2, "finding"]]);
  await correct(x, 2, { link: A }); await tick(x.env, { net: closed(), now: NOW + 300_000 });
  assert.deepEqual(searches(), [[1, "finding"], [2, "undone"], [3, "finding"]]);
  x.env.DB.exec("UPDATE ask_extend SET state = 'live' WHERE request_id = 3"); const live = await correct(x, 3, { link: B });
  assert.deepEqual([live.status, live.error, rows(x).length], [409, "this request already brings stories, so its link stays. Send the other link on its own", 2]);
});

test("ML-13: two requests about one refused story", async () => {
  // The same story from two sites that refuse; the second comes with its text, or gets it later, or from the tick. No page is read again and again.
  const TEXTS = ["Made-up robots win a large synthetic order", "Made-up maker sells its robots"].map((first) => `${first}\n${goOn}`);
  for (const text of TEXTS) for (const how of ["send", "later", "tick"]) {
    const w = world(), net = closed(); await sendD(w, 80);
    if (how === "send") await send(w.env, { kind: "miss", send_id: "b", message: E, input: text, want_score: "70" }, { net });
    else { await sendD(w, 70, E); if (how === "later") await correct(w, 2, { text }, net); }
    if (how === "tick") {
      w.env.DB.db.prepare("INSERT INTO ask_texts (request_id, text, sha256) VALUES (2, ?, 'syn')").run(text); w.env.DB.exec("UPDATE ask_requests SET read_state = 'reading' WHERE id = 2");
      assert.equal((await tick(w.env, { net, now: NOW + 5 * 60_000 })).read, 1);
    }
    const label = `${how} ${text.slice(0, 20)}`, own = how === "send" && text === TEXTS[1]; // sent with another headline: nothing says that it is the same story
    assert.ok(net.calls.length <= 1, label);
    assert.deepEqual([rows(w).map((r) => r.read_state), rows(w).map((r) => r.item_id)], [["ok", "ok"], [1, own ? 2 : 1]], label);
    assert.deepEqual(cards(w), [...(own ? [OLD] : []), [text.split("\n")[0], own ? E : D, "ok"]], label);
  }
  // Either of the two gets another link: that one goes, and the other's grade stays where it was given.
  for (const [first, second] of [[1, 2], [2, 1]]) {
    const w = world({ OWNER_GRADES: "on", ASK_EXAMPLES: "file" }); await sendD(w, 80); await sendD(w, 30); await correct(w, first, { link: A });
    assert.deepEqual([rows(w).map((r) => [r.id, r.item_id]), cards(w)], [[[second, 1], [3, 2]], [OLD, PORT]]);
    await correct(w, second, { text: `Made-up robots win their order\n${goOn}` }); w.grade("aux", 1, 50); w.grade("aux", 2, 50);
    await tick(w.env, { net: closed() }); await settleAsk(w.env, NOW); await fileTick(w.env, { now: NOW + 60_000 });
    assert.deepEqual(w.rows("SELECT item_id, owner_score FROM aux_feedback ORDER BY item_id").map((x) => [x.item_id, x.owner_score]), first === 1 ? [[1, 30], [2, 80]] : [[1, 80], [2, 30]]);
  }
  // What the one that goes had brought to the shared card goes with it.
  const w = world(); await sendD(w, 80); await sendD(w, 30, E); await correct(w, 2, { text: TEXTS[1] }); await correct(w, 2, { link: A });
  assert.deepEqual(cards(w), [OLD, [TEXTS[1].split("\n")[0], A, "ok"]]);
  // The second one gives the very link of the shared card: from then on that is the article it was sent for.
  const v = world(); await sendD(v, 80); await sendD(v, 30, E); await correct(v, 2, { link: D });
  for (let i = 0; i < 2; i++) assert.equal((await change(v.env, 2, "not_same", {}, { net: closed() })).status, 409);
  assert.deepEqual([rows(v).map((r) => [r.url, r.item_id]), cards(v)], [[[D, 1], [D, 1]], [OLD]]);
});

// Whether nothing went wrong in a made-up run: five stories on open and refusing sites, sent, added to, corrected, graded and ticked in any order, while a site opens or closes.
async function anyOrder(seed) {
  let x = seed * 7919 + 1; const rnd = (n) => { x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff; return (x >> 8) % n; }, one = (list) => list[rnd(list.length)];
  const NAMES = ["Made-up robots win a large synthetic order", "Forty synthetic cranes reach the invented port", "Invented railway tests seven made-up trams", "Synthetic harbour closes its made-up north gate", "Made-up drones deliver invented parcels downtown"], word = (s) => `story${"abcde"[s]}`;
  const slug = (s) => NAMES[s].toLowerCase().replace(/ /g, "-"), LINKS = NAMES.flatMap((_, s) => [`https://shut.example.com/a/${slug(s)}`, `https://closed.example.org/b/${slug(s)}`, `https://shut.example.net/${7301 + s}`, `https://open.example.com/${slug(s)}`, `https://open.example.org/c/${slug(s)}`].map((url, i) => ({ s, url, open: i > 2 })));
  const html = (s) => page({ og: NAMES[s], body: `<p>${`The ${word(s)} goes on in made-up words. `.repeat(14)}</p>` }), sites = Object.fromEntries(LINKS.map(({ s, url, open }) => [url, open ? html(s) : 403])), net = web(sites);
  // A text of story s: its first line is the headline, another headline, or no headline at all.
  const textOf = (s) => `${one([NAMES[s], `Another made-up headline about ${word(s)} today`, word(s)])}\nText ${rnd(1e6)} of ${word(s)}. ${`The ${word(s)} goes on in sent words. `.repeat(14)}`.trim();
  const w = world({ OWNER_GRADES: "on", ASK_EXAMPLES: "file", ...(rnd(4) ? {} : { ASK_EXTEND: "on" }) }), its = new Map(), log = []; let at = NOW;
  if (!rnd(3)) w.grade("coverage", w.cov(`https://wire.example.com/${rnd(5)}`, NAMES[rnd(5)]), 60);
  const about = (row) => NAMES.map((n, s) => s).filter((s) => [row.title, row.excerpt, row.url].some((v) => v && (v.includes(word(s)) || v.toLowerCase().replace(/[^a-z\d]+/g, "-").includes(slug(s)) || v.endsWith(`/${7301 + s}`))));
  const table = (r) => w.rows(`SELECT id, title, excerpt, url, state FROM ${r.pipeline === "aux" ? "aux_items" : "items"} WHERE id = ?`, r.item_id)[0], all = () => w.rows("SELECT * FROM ask_requests ORDER BY id");
  const settle = async () => { at += 3 * 60_000; await tick(w.env, { net, now: at }); await settleAsk(w.env, at); };
  for (let i = 0; i < 16; i++) {
    const before = net.calls.length, id = 1 + rnd(Math.max(1, its.size)), r = all().find((q) => q.id === id), had = its.get(id); let most = 1, what = rnd(16);
    at += 60_000;
    if (what < 3 || !r || (r.cancelled_at && what !== 8 && what !== 9)) {
      const { s, url } = one(LINKS), text = rnd(3) ? null : textOf(s), grade = rnd(4) ? 1 + rnd(100) : null;
      log.push(["send", url, text?.slice(0, 40), grade]);
      const a = await send(w.env, { kind: "miss", send_id: `n${i}`, message: url, ...(text ? { input: text } : {}), ...(grade ? { want_score: String(grade) } : {}) }, { net, now: at });
      assert.equal(a.status, 200); its.set(a.request.id, { s, text }); most = 2;
    } else if (what < 5) { const text = textOf(had.s); log.push(["text", id, text.slice(0, 40)]); const a = await change(w.env, id, "add_to", { text }, { net, now: at }); if (a.status === 200) had.text = text; else assert.equal(a.status, 409); most = 2;
    } else if (what < 8) {
      // Another story's link comes with that story's text and headline when one was sent before.
      const { s, url } = one(LINKS), text = had.text && s !== had.s ? textOf(s) : null, title = had.title && s !== had.s ? `A typed headline of ${word(s)} here` : null; log.push(["link", id, url, text?.slice(0, 40), title]);
      const a = await change(w.env, id, "add_to", { link: url, ...(text ? { text } : {}), ...(title ? { title } : {}) }, { net, now: at });
      // The request that goes on may be another one: the first one stays with its own story.
      if (a.status === 200) its.set(a.request.id, { s, text: text ?? had.text, title: had.title }); else assert.equal(a.status, 409); most = 2;
    } else if (what < 9) { log.push(["tick"]); await settle(); most = 10;
    } else if (what === 10) { had.title = true; log.push(["title", id]); const a = await change(w.env, id, "add_to", { title: `A typed headline of ${word(had.s)} here` }, { net, now: at }); assert.ok([200, 409].includes(a.status)); most = 2;
    } else if (what === 11) { const g = 1 + rnd(100); log.push(["grade", id, g]); assert.equal((await change(w.env, id, "edit", { want_score: String(g) }, { net, now: at })).status, 200); most = 0;
    } else if (what === 12) { log.push(["cancel", id]); if (!rnd(3)) assert.equal((await change(w.env, id, "cancel", {}, { net, now: at })).status, 200); most = 0;
    } else if (what === 13) { const { s, url, open } = one(LINKS); log.push(["site", url]); if (!open) sites[url] = sites[url] === 403 ? html(s) : 403; most = 0;
    } else if (what === 14) { log.push(["not same", id]); const a = await change(w.env, id, "not_same", {}, { net, now: at }); assert.ok([200, 409].includes(a.status)); most = 2;
    } else if (what === 15) { const ticker = one(["TST", "other"]); log.push(["company", id, ticker]); const a = await change(w.env, id, "add_to", { ticker }, { net, now: at }); assert.ok([200, 409].includes(a.status)); most = 2;
    } else {
      const open = ["items", "aux_items"].flatMap((T) => w.rows(`SELECT id, state, source_key, '${T}' AS T FROM ${T} WHERE state IN ('pending', 'claimed')`)), g = open.length ? one(open) : null; log.push(["zenith", g]);
      if (g && g.state === "pending" && !rnd(3)) w.env.DB.db.prepare(`UPDATE ${g.T} SET state = 'claimed', claimed_until = ? WHERE id = ?`).run(new Date(at + 10 * 60_000).toISOString(), g.id);
      else if (g) { if (g.T === "aux_items" && g.source_key === "ask_added" && !rnd(3)) w.grade("aux", g.id, null, { as: "covered", covered: "TST" }); else w.grade(g.T === "items" ? "coverage" : "aux", g.id, 1 + rnd(90)); await settleAsk(w.env, at); await fileTick(w.env, { now: at }); }
    }
    assert.ok(net.calls.length - before <= most, `${net.calls.length - before} page reads in one step: ${JSON.stringify(log)}`);
  }
  // Everything that is held is let go, graded and filed.
  w.env.DB.exec("UPDATE items SET state = 'pending', claimed_until = NULL WHERE state = 'claimed'; UPDATE aux_items SET state = 'pending', claimed_until = NULL WHERE state = 'claimed'");
  for (let i = 0; i < 4; i++) await settle();
  for (const T of ["items", "aux_items"]) for (const { id } of w.rows(`SELECT id FROM ${T} WHERE state = 'pending'`)) w.grade(T === "items" ? "coverage" : "aux", id, 50);
  await settleAsk(w.env, at); at += 10 * 60_000; await fileTick(w.env, { now: at });
  const said = JSON.stringify(log), stored = [...w.rows("SELECT excerpt FROM items"), ...w.rows("SELECT excerpt FROM aux_items")].map((q) => q.excerpt ?? "");
  for (const r of all().filter((q) => !q.cancelled_at)) {
    const { s, text } = its.get(r.id), row = r.item_id ? table(r) : null;
    assert.notEqual(r.read_state, "reading", said);
    if (text) assert.equal(w.rows("SELECT text FROM ask_texts WHERE request_id = ?", r.id)[0].text, text, said);
    // Its article is about the story it was sent for, and about no other.
    if (row) assert.deepEqual(about(row), [s], `${r.id} ${said} ${JSON.stringify(row)}`);
    else assert.equal(r.read_state, "needs_text", said);
    if (text) assert.ok(row?.excerpt, `${r.id} ${said}`);
    if (row?.excerpt?.includes("sent words")) assert.ok(stored.includes(row.excerpt));
  }
  // Every added article stands on a list, also one that a request left, unless a request that still stands (or that the analyst cancelled) says what it needs.
  assert.deepEqual(w.rows(`SELECT a.id, a.url FROM aux_items a JOIN aux_grades g ON g.id = a.grade_id WHERE a.source_key = 'ask_added' AND a.state = 'graded' AND g.band = 'covered'
    AND NOT EXISTS (SELECT 1 FROM items i WHERE (i.nm_rowid = a.nm_rowid OR i.url = a.url) AND i.state != 'skipped')
    AND NOT EXISTS (SELECT 1 FROM ask_requests r WHERE r.pipeline = 'aux' AND r.item_id = a.id AND NOT EXISTS (SELECT 1 FROM ask_events e WHERE e.request_id = r.id AND e.event = 'went_on'))`), [], said);
  for (const [p, T] of [["coverage", "feedback"], ["aux", "aux_feedback"]]) for (const f of w.rows(`SELECT f.id, f.item_id, f.owner_score FROM ${T} f WHERE NOT EXISTS (SELECT 1 FROM label_removals x WHERE x.pipeline = '${p}' AND x.feedback_id = f.id)`)) {
    const mine = all().filter((r) => r.pipeline === p && r.item_id === f.item_id && r.want_score !== null && !r.cancelled_at).pop();
    assert.deepEqual([mine?.want_score, mine && about(table(mine))], [f.owner_score, [its.get(mine?.id)?.s]], said);
  }
  return { filed: w.rows("SELECT id FROM feedback").length + w.rows("SELECT id FROM aux_feedback").length, left: w.rows("SELECT id FROM ask_events WHERE event = 'went_on'").length, moved: w.rows("SELECT id FROM ask_events WHERE event = 'moved'").length };
}
test("ML-14: any order", async () => {
  const from = Number(process.env.ML14_FROM ?? 1), out = { filed: 0, left: 0, moved: 0 }, quiet = mock.method(console, "error", () => {});
  try { for (let seed = from; seed < from + Number(process.env.ML14_RUNS ?? 40); seed++) { const one = await anyOrder(seed); out.filed += one.filed; out.left += one.left; out.moved += one.moved; } assert.deepEqual(quiet.mock.calls.map((c) => c.arguments), []); } finally { quiet.mock.restore(); }
  assert.ok(out.filed > 20 && out.left > 20 && out.moved > 5, JSON.stringify(out));
});

test("ML-4: an answer also when nothing can be read", async () => {
  const w = world(), BARE = "https://files.example.com/7301.pdf";
  await send(w.env, { kind: "miss", send_id: "s", message: `${BARE} Is it in?`, want_score: "81" }, { net: web({ [BARE]: 403 }) });
  const cur = await open(w, 1), { text, html } = await say(w, 1);
  assert.deepEqual([cur.needs, cur.asked.outcome, cur.near], ["refused", "not_collected", []]);
  has(text, "files.example.com does not let Zenith open this page.", "Zenith had not collected this page. Paste the article's text, or attach its PDF.", "Your 81 is saved for it.");
  const form = /<div class="ans me"[^]*?<\/form>/.exec(html)[0];
  assert.deepEqual([...form.matchAll(/ name="(text|pdf|title|link)"/g)].map((m) => m[1]), ["text", "pdf", "title", "link"]);
  // The close news is only a likeness: a word too long for the database's search is left out, and a search that fails is none.
  const n = world(), id = n.cov("https://news.example.com/cranes/1", RELEASE);
  assert.deepEqual(await relatedTo(n.env, `${"ü".repeat(30)} Synthetic Cranes Guild Guide`, NOW), [{ pipeline: "coverage", item_id: id }]);
  assert.deepEqual(await relatedTo(n.env, "Cranes and robots", NOW), []);
  const quiet = mock.method(console, "error", () => {});
  try { assert.deepEqual(await relatedTo({ DB: { prepare: () => ({ bind: () => ({}) }), batch: async () => { throw new Error("made-up"); } } }, RELEASE, NOW), []); } finally { quiet.mock.restore(); }
});

test("ML-5: refusals", async () => {
  const w = world(), many = (n) => Array.from({ length: n }, (_, i) => `https://example.com/story/${i}`).join("\n");
  for (const [body, error] of [
    [{ message: many(6) }, "this message has 6 links. Send up to 5 at a time"],
    [{ message: `${many(1)} https://localhost/x-1` }, "that link is not a public web address"],
    [{ message: many(2), input: "A typed made-up headline" }, "a text, a headline or a PDF goes with one link. Send the other links on their own"],
    [{ message: `${A} beats ${B}`, link: A }, "a text, a headline or a PDF goes with one link. Send the other links on their own"],
    [{ message: "It matters to me" }, "add the article's link, or paste its text under +"],
  ]) { const a = await send(w.env, { kind: "miss", send_id: "s", ...body }); assert.deepEqual([a.status, a.error], [400, error]); }
  assert.deepEqual(rows(w), []);
  // A text goes with the one article the grade is meant for. The link in the sentence stays in the reason.
  await send(w.env, { kind: "miss", send_id: "t", message: `${A}\nBetter than ${B}`, input: `A made-up story sent as a text\n${"Its synthetic words go on for a while. ".repeat(12)}`, want_score: "80" }, { net: web({ [A]: 403 }) });
  assert.deepEqual(rows(w).map((r) => [r.url, r.why, r.want_score, r.read_state]), [[A, `Better than ${B}`, 80, "ok"]]);
  // A website in the box of an older page never takes the place of the article's link beside it.
  const o = world(); await send(o.env, { kind: "miss", send_id: "s", input: "example.com", link: A }, { net: both() });
  assert.deepEqual(rows(o).map((r) => [r.url, r.outcome]), [[A, "added"]]);
});

test("ML-6: a slow page leaves the others to the tick", async () => {
  const w = world(), real = Date.now; let extra = 0;
  const net = { fetchImpl: async () => { extra += 30_000; return new Response("", { status: 403 }); } };
  mock.method(Date, "now", () => real() + extra);
  try { await send(w.env, { kind: "miss", send_id: "s", message: M }, { net }); } finally { mock.restoreAll(); }
  assert.deepEqual(rows(w).map((r) => r.read_state), ["ok", "reading"]);
  await tick(w.env, { ...shut, now: NOW + 5 * 60_000 });
  assert.deepEqual(rows(w).map((r) => r.read_state), ["ok", "ok"]);
});

test("ML-7: the page says it", async () => {
  const w = world({ ASK_EXAMPLES: "file" }), id = w.cov("https://news.example.com/cranes/1", RELEASE); w.grade("coverage", id, 58);
  await send(w.env, { kind: "miss", send_id: "s", message: M, want_score: "81" }, shut);
  for (const look of [true, false]) has((await say(w, 1, { look })).text, look ? "Zenith missed both and is adding them now, with your 81." : "Zenith missed this and is adding it now, with your 81.", "files.example.com did not let Zenith open the page, so its headline is taken from its address.",
    "Paste the text or attach the PDF to have all of it read.", "Zenith has news close to it:", `${RELEASE}, graded 58, since`, look ? "2 of 2" : "Also in this message");
});

test("ML-8: compared with", async () => {
  const w = world({ OWNER_GRADES: "on" }), old = w.cov(B, "A made-up railway orders sixty robots"); w.grade("coverage", old, 60);
  w.env.DB.exec("UPDATE items SET excerpt = 'The made-up body.', excerpt_status = 'ok'");
  await send(w.env, { kind: "miss", send_id: "s", message: `${A} is worth 90, much better than ${B}, which Zenith graded too high`, want_score: "90" }, { net: both() });
  const WHY = "paper.example.com is worth 90, much better than paper.example.org, which Zenith graded too high";
  assert.deepEqual(rows(w).map((r) => [r.url, r.want_score, r.why]), [[A, 90, WHY], [B, null, WHY]]);
  await fileTick(w.env, { now: NOW + 60_000 });
  assert.deepEqual(w.rows("SELECT * FROM feedback WHERE item_id = ?", old), [], "no correction on the one it was compared with");
  const ASK = "Its link stood inside your sentence, so your grade was not put on it. What would you grade it?";
  const first = await say(w, 1, { look: false }), second = await say(w, 2, { look: false }), one = await say(w, 1);
  assert.ok(!first.text.includes(ASK));
  has(first.text, "Zenith missed this and is adding it now, with your 90.", "It has no grade from you yet.");
  // The newer look has the two in one view: the second one asks, and only that one.
  assert.equal(one.text.split(ASK).length, 2); assert.ok(one.text.indexOf(ASK) > one.text.indexOf("2 of 2"));
  has(second.text, "graded 60.", ASK);
  has(second.text, "worth 90, much better than paper.example.org/made-up-rail, which Zenith graded too high");
  assert.match(second.html, /<details open><summary class="pill">Add my grade<\/summary>/);
  // Once it has one, nothing asks any more.
  await change(w.env, 2, "edit", { want_score: "40" });
  assert.ok(!(await say(w, 2)).text.includes(ASK));
  assert.ok(!(await say(w, 1, { look: false })).text.includes("It has no grade from you yet."));
  // Without a grade in the message there is none that was left off.
  const v = world(); await send(v.env, { kind: "miss", send_id: "s", message: `${A} beats ${B}` }, { net: both() });
  has((await say(v, 2)).text, "Nothing more to do.");
  const u = world(); await send(u.env, { kind: "miss", send_id: "s", message: `${A} beats ${B}`, want_score: "90" }, { net: both() });
  assert.ok(!(await say(u, 2)).text.includes("Nothing more to do."), "it asks for the grade");
  assert.ok(!(await say(v, 2)).text.includes(ASK));
});

test("ML-9: a website", async () => {
  const SAYS = ["is noted.", "It is a website and not one article, and Zenith does not follow a website from here yet. Add the link of one article there that matters to you."];
  for (const body of [...["example.com", "Example.com", "example.com/", "www.example.com", "www.example.com/", "https://example.com", "https://example.com/", "Please follow example.com, it has port news"].map((message) => ({ message })), { input: "example.com" }, { input: "https://example.com" }, { link: "example.com" }, { message: "It has port news", link: "example.com" }]) {
    const w = world(), a = await send(w.env, { kind: "miss", send_id: "s", want_score: "80", ...body });
    assert.deepEqual([a.status, rows(w).length, rows(w)[0].read_state, rows(w)[0].want_score], [200, 1, "needs_text", 80], JSON.stringify(body));
    has((await say(w, 1)).text, "example.com is noted.", ...SAYS);
  }
  // Nothing is looked up, fetched or added for it, and the list names it. The link of an article there goes on as any other, with the grade.
  const w = world(), net = both(); await send(w.env, { kind: "miss", send_id: "s", message: "paper.example.com\nPort news", want_score: "80" }, { net });
  assert.deepEqual([net.calls, w.rows("SELECT id FROM aux_items"), w.rows("SELECT event, detail_json FROM ask_events").map((e) => [e.event, e.detail_json])], [[], [], [["message", "{}"], ["read_text", '{"state":"needs_text","why":"site"}']]]);
  has((await say(w, 1, { look: false })).text, "paper.example.com is noted.");
  has((await say(w, 1)).text, "The website paper.example.com");
  await change(w.env, 1, "add_to", { link: A }, { net });
  assert.deepEqual(rows(w).map((r) => [r.url, r.title, r.why, r.want_score, r.outcome]), [[A, "A made-up port orders forty cranes", "Port news", 80, "added"]]);
  // Beside an article it is a request of its own, without the article's grade; it asks for no grade.
  const b = world(); await send(b.env, { kind: "miss", send_id: "s", message: `${A}\nexample.org`, want_score: "80" }, { net: both() });
  assert.deepEqual(rows(b).map((r) => [r.url, r.want_score, r.read_state]), [[A, 80, "ok"], ["https://example.org", null, "needs_text"]]);
  assert.ok(!(await say(b, 2)).text.includes("What would you grade it?"));
  // Beside a text it only names the publisher, as before.
  const t = world(); await send(t.env, { kind: "miss", send_id: "s", message: "https://example.com", input: `A made-up story sent as a text\n${"Its synthetic words go on for a while. ".repeat(12)}` });
  assert.equal(rows(t)[0].outcome, "added");
});

test("ML-10: its score and the grader's own sentence", async () => {
  const w = world(), id = w.cov(A, "A made-up port orders forty cranes"); w.grade("coverage", id, 82);
  await send(w.env, { kind: "miss", send_id: "s", message: A }, { net: both() });
  const { text } = await say(w, 1);
  has(text, "from paper.example.com, graded 82.");
  assert.equal(text.split("Synthetic why").length, 2, "said once: the card under the answer has it");
  // A copy of an earlier story has no grade of its own on its card: the answer says the earlier one's.
  const c = world(), first = c.cov("https://wire.example.com/1", "A made-up port orders forty cranes"), copy = c.cov(A, "Forty made-up cranes for a port"); c.grade("coverage", first, 77); c.grade("coverage", copy, null, { dup_of: first });
  c.env.DB.exec(`UPDATE ask_requests SET pipeline = 'coverage', item_id = ${copy}`);
  await send(c.env, { kind: "miss", send_id: "s", message: A }, { net: both() }); c.env.DB.exec(`UPDATE ask_requests SET pipeline = 'coverage', item_id = ${copy}`);
  has((await say(c, 1)).text, "graded 77.");
  assert.equal((await open(c, 1)).on.why, "Synthetic why");
});

test("ML-11: a copy whose grader never ran", async () => {
  // copy-setup.js idleState: nothing on the page may say that it is being graded, or by when.
  const w = world(); w.cov(B, "A made-up railway orders sixty robots");
  await send(w.env, { kind: "miss", send_id: "s", message: `${A}\n${B}\nGood.`, want_score: "80" }, { net: both() });
  const NOW_WORDS = /is adding it now|normally by|running late|being graded|due by/, late = NOW + 26 * 3_600_000;
  for (const look of [true, false]) for (const id of [1, 2]) for (const now of [NOW, late]) {
    const { text } = await say(w, id, { look, now, idle: "grader" });
    has(text, "Saved. It is graded once grading starts here.");
    assert.doesNotMatch(text, NOW_WORDS);
  }
  has((await say(w, 1, { idle: "list" })).text, "Zenith missed this and has added it, with your 80.", "It is graded once your list is in.");
  has((await say(w, 1)).text, "Zenith missed this and is adding it now, with your 80.", "Zenith's grade: normally by");
});
