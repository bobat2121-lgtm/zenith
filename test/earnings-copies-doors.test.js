// Earnings summaries in two copies, at the front doors: off as a copy is built, and then, switched on, the tokens, sign-ins, ids and
// companies of one tried on the other. Nothing opens and no row of either moves.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { dropTemp } from "./helpers/copies.js";
import { codeFor, issue, makePair } from "./helpers/isolation.js";
import { COPIES, DOORS, ETOK, OWN, PAGES, WORD, builds, card, claim, moved, otherOf, seed, shots, signIn, snapshot, submit, tokensOf, w, wordsOf, work, workingPair } from "./helpers/earnings-copies.js";

after(dropTemp);
let built;
before(async () => { built = await builds(); });
const both = async (fn) => { for (const copy of COPIES) await fn(copy, otherOf(copy)); };

test("the look works: each copy's own claim, page and list do hold its own words", async () => {
  const p = await workingPair(built);
  await both(async (copy) => {
    const c = p[copy];
    assert.ok(JSON.stringify(c.claimed).includes(w(copy, "sheet")), "the claim holds its own sheet");
    const page = await c.fetch(`/p/earnings?e=${c.ids.tst}`, { cookie: c.cookie });
    assert.equal(page.status, 200);
    for (const place of ["card", "note", "paste"]) assert.ok(page.text.includes(w(copy, place)), place);
    assert.ok((await c.fetch("/v1/earnings", { token: c.env.APP_TOKEN })).text.includes(w(copy, "card")));
  });
  assert.equal(p.a00.ids.tst, p.a99.ids.tst, "the two copies' event numbers do collide");
  assert.deepEqual(COPIES.map((x) => wordsOf(otherOf(x), JSON.stringify(snapshot(p[x].dbs)))), [[], []]);
});

test("off: as copies are built, every earnings address is shut, even for the copy's own people, and a tick does nothing", async () => {
  const p = await makePair(built);                       // no change to the build's own settings
  await both(async (copy) => {
    const c = p[copy];
    assert.equal(c.env.EARNINGS, "off", "the build's own setting");
    for (const k of ["EARNINGS_FIRE_URL", "EARNINGS_FIRE_TOKEN"]) assert.equal(c.env[k], undefined, k);
    seed(c);                                             // even with rows there
    c.cookie = await signIn(c);
  });
  const was = shots(p);
  await both(async (copy, other) => {
    const c = p[copy];
    for (const [what, path, opts] of DOORS()) {
      if (what.startsWith("administrator") || what === "calendar") continue; // the administrator's own view works while off
      const r = await c.fetch(path, { ...opts, token: c.env.ADMIN_TOKEN });
      assert.equal(r.status, 409, `${what} with its own administrator token`);
      assert.match(r.text, /earnings is off/);
      assert.equal((await c.fetch(path, { ...opts, token: ETOK(other) })).status, 401, what);
      assert.ok([401, 403, 409].includes((await c.fetch(path, { ...opts, token: ETOK(copy) })).status), `${what} with its own earnings token`);
    }
    for (const path of ["/p/earnings", "/p/earnings?e=1"]) assert.equal((await c.fetch(path, { cookie: c.cookie })).status, 404);
    assert.equal((await c.fetch("/p/api/earnings", { cookie: c.cookie, body: { action: "regenerate", event_id: 1 } })).status, 404);
    const { sent } = await c.tick();
    assert.ok(!sent.some((s) => /anthropic|stockanalysis|routines/.test(s.url)), "no start, no transcript request");
  });
  assert.deepEqual(moved(p, was).filter((t) => t.includes("earnings_")), []);
});

test("tokens: every token of one copy, at every earnings address of the other", async () => {
  const p = await workingPair(built), was = shots(p);
  await both(async (copy, other) => {
    const c = p[copy];
    for (const [name, token] of Object.entries(tokensOf(other))) {
      for (const n of [1, 2, 3]) for (const [what, path, opts] of DOORS(n)) {
        const r = await c.fetch(path, { ...opts, token });
        assert.equal(r.status, 401, `${copy} ${what} with ${other}'s ${name}`);
        assert.equal(r.text, '{"error":"unauthorized"}');
      }
    }
  });
  assert.deepEqual(moved(p, was), []);
});

test("sign-ins: a session, a one-time code or an app token of one copy, on the other's earnings pages and forms", async () => {
  const p = await workingPair(built);
  await both(async (copy, other) => {
    const c = p[copy], o = p[other], code = codeFor(other, 2);
    await issue(o, "computer", code);
    const was = shots(p);
    for (const cookie of [o.cookie, null]) for (const path of PAGES(1)) {
      const r = await c.fetch(path, { cookie });
      assert.equal(r.status, 303, path);
      assert.match(r.headers.get("location"), /\/p\/login/);
      assert.deepEqual([wordsOf("a00", r.text), wordsOf("a99", r.text)], [[], []]);
    }
    for (const cookie of [o.cookie, null]) for (const body of [{ action: "regenerate", event_id: 1 }, { action: "mark_wrong", event_id: 1, summary_id: 1, note: "x" }, { action: "paste_url", event_id: 1, url: "https://example.com/x" }]) {
      assert.equal((await c.fetch("/p/api/earnings", { cookie, body })).status, 403);
    }
    assert.deepEqual(moved(p, was), []);
    assert.equal(await signIn(c, { code }), null);
    assert.equal(await signIn(c, { token: o.env.APP_TOKEN }), null);
    assert.ok(moved(p, was).every((t) => t === `${copy} core.portal_tries`), "only its own count of wrong tries");
  });
});

test("ids: a claim for an event number only the other copy has", async () => {
  const p = await workingPair(built), c = p.a00, o = p.a99, was = shots(p);
  for (const n of [o.ids.example_kites, o.ids.TSQ]) {
    for (const token of [c.etok, c.env.ADMIN_TOKEN]) {
      const r = await claim(c, token, { event_id: n });
      assert.deepEqual([r.status, r.text], [404, '{"error":"unknown event"}']);
    }
    for (const [path, status] of [[`/v1/earnings?view=event&e=${n}`, 404]]) assert.equal((await c.fetch(path, { token: c.env.APP_TOKEN })).status, status);
    assert.equal((await c.fetch(`/p/earnings?e=${n}`, { cookie: c.cookie })).status, 404);
    for (const action of ["regenerate", "mark_wrong", "paste_url", "set_call_time"]) {
      const r = await c.fetch("/v1/earnings/action", { token: c.env.APP_TOKEN, body: { action, event_id: n, summary_id: 1, url: "https://example.com/x", call_at: new Date().toISOString() } });
      assert.equal(r.status, 404, action);
    }
  }
  assert.deepEqual(moved(p, was), []);
});

test("ids: a claim for a number both copies use gives the copy's own event, whatever else the request says", async () => {
  const p = await workingPair(built);
  await both(async (copy, other) => {
    const c = p[copy], o = p[other], was = snapshot(o.dbs);
    const r = await claim(c, c.etok, { event_id: 2, copy: other, copy_id: other, universe_id: "u2", ticker: OWN[other], subject: OWN[other], text_ids: [1, 2, 3], claim_id: o.claimed.claim_id },
      { "x-zenith-copy": other, "x-forwarded-host": `zenith-${other}.example.workers.dev` });
    assert.equal(r.status, 200);
    assert.equal(r.json.event.subject, OWN[copy]);
    assert.ok(wordsOf(copy, r.text).length >= 2);
    assert.deepEqual(wordsOf(other, r.text), []);
    const open = await claim(c, c.etok, {});             // the open claim takes what is due here
    assert.equal(open.status, 200);
    assert.deepEqual(wordsOf(other, open.text), []);
    assert.deepEqual(JSON.stringify(snapshot(o.dbs)), JSON.stringify(was));
  });
});

test("ids: a summary sent with the other copy's claim id, or for the other's event", async () => {
  const p = await workingPair(built), live = {};
  for (const x of COPIES) { live[x] = await claim(p[x], p[x].etok, { event_id: 2 }); assert.equal(live[x].status, 200); }
  await both(async (copy, other) => {
    const c = p[copy], o = p[other], theirs = live[other], mine = live[copy];
    const was = shots(p);
    for (const [id, body] of [[o.claimed.claim_id, card(copy, 1)], [o.claimed.claim_id, card(other, 1)], [theirs.json.claim_id, card(copy, 2)], [mine.json.claim_id, card(copy, 1)], [mine.json.claim_id, card(copy, 3)]]) {
      for (const token of [c.etok, c.env.ADMIN_TOKEN]) {
        const r = await submit(c, token, id, body);
        assert.deepEqual([r.status, r.text], [409, '{"error":"unknown claim"}']);
      }
    }
    assert.deepEqual(moved(p, was), []);
  });
});

test("companies: a list or a page asked for the other copy's company", async () => {
  const p = await workingPair(built);
  await both(async (copy, other) => {
    const c = p[copy];
    for (const t of [OWN[other], ...(other === "a99" ? ["TSQ"] : [])]) {
      const r = await c.fetch(`/v1/earnings?ticker=${t}&days=90`, { token: c.env.APP_TOKEN });
      assert.deepEqual([r.status, r.json.events], [200, []]);
      const page = await c.fetch(`/p/c/${t}`, { cookie: c.cookie });
      assert.deepEqual(wordsOf(other, page.text), []);
      assert.ok(!page.text.includes(w(other, "card")));
    }
    const all = await c.fetch("/v1/earnings?days=90", { token: c.env.APP_TOKEN });
    assert.ok(!all.text.includes(OWN[other]));
    assert.deepEqual(wordsOf(other, all.text), []);
  });
});

test("ids: marking wrong, rewriting or re-timing on numbers both use moves only the copy's own rows", async () => {
  const p = await workingPair(built);
  await both(async (copy, other) => {
    const c = p[copy], o = p[other], was = snapshot(o.dbs);
    for (const body of [{ action: "mark_wrong", event_id: 1, summary_id: o.summaryId, note: "mine" }, { action: "regenerate", event_id: 1 }, { action: "paste_url", event_id: 1, url: "https://example.com/y" },
      { action: "set_call_time", event_id: 1, call_at: new Date().toISOString() }]) {
      assert.equal((await c.fetch("/v1/earnings/action", { token: c.env.APP_TOKEN, body })).status, 200, body.action);
    }
    assert.deepEqual(JSON.stringify(snapshot(o.dbs)), JSON.stringify(was), `${other} is untouched`);
  });
});

test("the other private entrances: the sign-in gate's door on a copy's Worker", async () => {
  const p = await workingPair(built);
  await both(async (copy, other) => {
    const { PortalEntry } = await p[other].imp("main.js");
    const req = () => new Request(`${p[other].origin}/p/earnings?e=1`);
    for (const props of [{ client: "zenith-gate" }, { client: "zenith-gate", copy }, { client: `zenith-${copy}` }, undefined]) {
      const r = await new PortalEntry({ props, waitUntil() {} }, p[other].env).handlePortal(req(), { user_id: "u", workspace_id: "w", role: "owner", read_only: false });
      assert.equal(r.status, 404);
      assert.deepEqual(wordsOf(other, await r.text()), []);
    }
  });
});
