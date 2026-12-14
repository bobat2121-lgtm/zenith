// Tab state (owner, 2026-12-07): the Coverage and Auxiliary tabs keep their place across tab switches, two quick taps
// on a tab open its For You at the top, a reload or a home-screen launch starts clean, and Load more appends in place.
//  TS-1  tabState (portal-shell.js): the state logic the page script embeds, run over an in-memory store.
//  TS-2  the page carries that very code in its one nonce'd script under the unchanged CSP, and it runs there.
//  TS-3  Load more keeps its plain link (class "pager" on its paragraph only); the next page starts with this page's
//        cards, so the script can append what follows; the wide view's Older stays a plain link.
// Synthetic rows only (example.com, syn_* sources).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadWorkerModule, pfetch, sessionEnv, sessionCookie } from "./helpers/portal.js";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { TAB_STATE_JS, PORTAL_CSP } = await import("../worker/src/portal-shell.js");
// The state logic is source text the page embeds as is; the tests evaluate the same text.
const tabState = new Function(`return (${TAB_STATE_JS});`)();
const { worker } = await loadWorkerModule();

// An in-memory Storage.
function memStore() {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test("TS-1: tab taps go to the tab's saved place, and the next page restores it once", () => {
  const st = memStore();
  const T = tabState(st);
  assert.equal(T.keyOf("/p/coverage"), "coverage");
  assert.equal(T.keyOf("/p/aux"), "aux");
  assert.equal(T.keyOf("/p/search"), null);
  assert.equal(T.keyOf("/p/coverage/x"), null);
  assert.equal(T.clean("/p/coverage", "?src=home"), "/p/coverage", "the home-screen marker is never kept");
  assert.equal(T.clean("/p/aux", "?mode=latest&src=home&limit=80"), "/p/aux?mode=latest&limit=80");
  // Auxiliary Latest, scrolled, two pages loaded.
  T.save("aux", "/p/aux?mode=latest&limit=80", 2400.4, "a77", -35.6);
  assert.deepEqual(T.get("aux"), { url: "/p/aux?mode=latest&limit=80", y: 2400, a: "a77", o: -36 });
  // A place for another tab's URL, or a foreign URL, is never stored.
  T.save("coverage", "/p/aux?mode=latest", 10, "", 0);
  T.save("coverage", "https://example.com/p/coverage", 10, "", 0);
  assert.equal(T.get("coverage"), null);
  // From Coverage, a tap on Auxiliary opens its saved place.
  const t0 = 1_000_000;
  assert.deepEqual(T.tap("aux", "coverage", t0), { act: "go", url: "/p/aux?mode=latest&limit=80" });
  // That page load restores it, once.
  assert.deepEqual(T.start("navigate", "/p/aux", "?mode=latest&limit=80", t0 + 900), T.get("aux"));
  assert.equal(T.start("navigate", "/p/aux", "?mode=latest&limit=80", t0 + 1000), null, "the go is read once");
  // A tab with no saved place opens its For You; no restore follows.
  assert.deepEqual(T.tap("coverage", "aux", t0 + 5000), { act: "go", url: "/p/coverage" });
  assert.equal(T.start("navigate", "/p/coverage", "", t0 + 5500), null);
  // A go is honoured only by the page it named, and only soon.
  T.tap("aux", "coverage", t0 + 9000);
  assert.equal(T.start("navigate", "/p/aux", "", t0 + 9300), null, "another URL on the tab");
  T.tap("aux", "coverage", t0 + 20_000);
  assert.equal(T.start("navigate", "/p/aux", "?mode=latest&limit=80", t0 + 40_000), null, "too late");
  // Back or forward does not restore (the browser does).
  T.tap("aux", "coverage", t0 + 50_000);
  assert.equal(T.start("back_forward", "/p/search", "", t0 + 50_200), null);
});

test("TS-1: one tap on the open tab goes to the top; two quick taps reset that tab to For You", () => {
  const st = memStore();
  const T = tabState(st);
  T.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
  T.save("coverage", "/p/coverage?limit=80", 500, "i9", 0);
  assert.deepEqual(T.tap("aux", "aux", 10_000), { act: "top" });
  assert.ok(T.get("aux"), "a single tap keeps the place");
  // Second tap within 350 ms: reset, the place forgotten, no pending restore.
  assert.deepEqual(T.tap("aux", "aux", 10_300), { act: "reset", url: "/p/aux" });
  assert.equal(T.get("aux"), null);
  assert.ok(T.get("coverage"), "the other tab keeps its place");
  assert.equal(T.start("navigate", "/p/aux", "", 10_600), null);
  // A double tap that starts on another tab's page (the first tap already opened the saved place): still a reset.
  T.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
  assert.deepEqual(T.tap("aux", "coverage", 20_000), { act: "go", url: "/p/aux?mode=latest" });
  assert.deepEqual(T.tap("aux", "aux", 20_200), { act: "reset", url: "/p/aux" }, "second tap on the new page");
  assert.equal(T.start("navigate", "/p/aux", "", 20_500), null, "the first tap's restore is dropped");
  T.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
  T.tap("aux", "coverage", 30_000);
  assert.deepEqual(T.tap("aux", "coverage", 30_100), { act: "reset", url: "/p/aux" }, "second tap still on the old page");
  // A second tap a slow load held until the new page showed: a double while that page is fresh (up 350 ms or less).
  T.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
  T.tap("aux", "coverage", 35_000);
  assert.deepEqual(T.tap("aux", "aux", 35_900, true), { act: "reset", url: "/p/aux" }, "fresh page, first tap 900 ms before");
  T.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
  T.tap("aux", "coverage", 36_000);
  assert.deepEqual(T.tap("aux", "aux", 36_900, false), { act: "top" }, "the page has been up a while: a single tap");
  T.tap("aux", "coverage", 37_000);
  assert.deepEqual(T.tap("aux", "aux", 43_000, true), { act: "top" }, "the first tap too long ago");
  T.tap("coverage", "aux", 44_000);
  assert.deepEqual(T.tap("aux", "aux", 44_300, true), { act: "top" }, "the first tap was on the other tab");
  // Slower than 350 ms, or on another tab: not a double.
  T.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
  T.tap("aux", "aux", 40_000);
  assert.deepEqual(T.tap("aux", "aux", 40_400), { act: "top" });
  T.tap("coverage", "aux", 50_000);
  assert.deepEqual(T.tap("aux", "coverage", 50_100), { act: "go", url: "/p/aux?mode=latest" });
  // A third quick tap after a reset is a single tap again.
  T.tap("aux", "aux", 60_000);
  assert.equal(T.tap("aux", "aux", 60_100).act, "reset");
  assert.deepEqual(T.tap("aux", "aux", 60_200), { act: "top" });
});

test("TS-1: a reload or a home-screen launch forgets both tabs; blocked storage keeps nothing and taps are plain", () => {
  for (const [type, search] of [["reload", ""], ["reload", "?mode=latest"], ["navigate", "?src=home"], ["", "?src=home"]]) {
    const T = tabState(memStore());
    T.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
    T.save("coverage", "/p/coverage?limit=80", 500, "i9", 0);
    T.tap("coverage", "aux", 1000);
    assert.equal(T.start(type, "/p/coverage", search, 1200), null, `${type} ${search}`);
    assert.equal(T.get("aux"), null, `${type} ${search}: aux forgotten`);
    assert.equal(T.get("coverage"), null, `${type} ${search}: coverage forgotten`);
    assert.deepEqual(T.tap("coverage", "coverage", 1300), { act: "top" }, "no double tap spans a reload");
  }
  const N = tabState(null);
  N.save("aux", "/p/aux?mode=latest", 900, "a3", 10);
  assert.equal(N.get("aux"), null);
  assert.deepEqual(N.tap("aux", "coverage", 1), { act: "go", url: "/p/aux" });
  assert.equal(N.start("navigate", "/p/aux", "", 2), null);
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  const B = tabState(broken);
  B.save("aux", "/p/aux", 1, "", 0);
  assert.deepEqual(B.tap("aux", "coverage", 1), { act: "go", url: "/p/aux" });
  const junk = memStore();
  junk.setItem("zt:s:aux", "{not json");
  junk.setItem("zt:s:coverage", JSON.stringify({ url: "https://example.com/" }));
  const J = tabState(junk);
  assert.equal(J.get("aux"), null);
  assert.equal(J.get("coverage"), null);
});

// --- The page ----------------------------------------------------------------------------------------------------
const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const HOUR = 3_600_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
function items(env, n) {
  const db = env.DB.db;
  for (let i = 1; i <= n; i++) {
    const id = Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
        skip_reason, attempts) VALUES (?, 'syn_a', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
      .run(910_000 + i, CT, `https://example.com/t/${i}`, `Synthetic tab item ${i}`, ago(3 * HOUR), ago(HOUR + i * 1000), ago(HOUR + i * 1000)).lastInsertRowid);
    const gid = Number(db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, flags, confidence, read_source, graded_at)
      VALUES (?, ?, 'run-1', 'r-test', 'm', 75, 'digest', 'Synthetic why.', 'Synthetic hook.', '["reason:material"]', 0.8, 1, ?)`).run(id, CT, ago(HOUR)).lastInsertRowid);
    db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  }
}
const CARD_RE = /<article class="card( aux)?" id="[ai](\d+)"><div class="ic/g;
const cardIds = (text) => [...text.matchAll(CARD_RE)].map((m) => Number(m[2]));

test("TS-2: the feed tab carries the tab-state code in its one nonce'd script, under the same CSP, and that code runs", async () => {
  const env = sessionEnv();
  items(env, 3);
  const cookie = await sessionCookie(env);
  for (const path of ["/p/coverage", "/p/aux", "/p/search", "/p/today"]) {
    const r = await pfetch(worker, env, path, { cookie });
    assert.equal(r.status, 200, path);
    const csp = r.headers.get("content-security-policy");
    const n = /script-src 'nonce-([A-Za-z0-9]+)'/.exec(csp)[1];
    assert.equal(csp, PORTAL_CSP(n), `${path}: the shell's one policy`);
    assert.match(csp, /script-src 'nonce-[A-Za-z0-9]+'; style-src 'nonce-[A-Za-z0-9]+'; img-src 'self' data:;.* connect-src 'self';/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|unsafe-hashes/, path);
    const scripts = [...r.text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1, path);
    assert.equal(scripts[0][1], ` nonce="${n}"`, path);
    const src = scripts[0][2];
    assert.doesNotThrow(() => new Function(src), `${path}: the script parses`);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/, path);
    // The embedded tabState is the exported text, and it runs. It is text, not a function's printed source: the deploy
    // bundler wraps inner functions in a __name helper that does not exist in the browser.
    const m = /var TS = \((function tabState\(store\) \{[\s\S]*?\n\})\)\(store\);/.exec(src);
    assert.ok(m, `${path}: the tab-state code is in the page`);
    assert.equal(m[1], TAB_STATE_JS, `${path}: the very code the tests run`);
    assert.doesNotMatch(src, /__name|__defProp/, `${path}: no bundler helper in the page script`);
    const T = new Function(`return (${m[1]});`)()(memStore());
    T.save("coverage", "/p/coverage?mode=latest", 120, "i1", 4);
    assert.deepEqual(T.tap("coverage", "aux", 1), { act: "go", url: "/p/coverage?mode=latest" });
    // Both tab links are plain links still (the script only intercepts them).
    assert.match(r.text, /<nav class="tabs" aria-label="Sections"><a href="\/p\/coverage"[^>]*>/, path);
    assert.match(r.text, /<a href="\/p\/aux"[^>]*>/, path);
  }
});

test("TS-3: Load more keeps its link; the next page starts with this page's cards; Older stays a plain link", async () => {
  const env = sessionEnv();
  items(env, 85);
  const cookie = await sessionCookie(env);
  const first = await pfetch(worker, env, "/p/coverage", { cookie });
  assert.ok(first.text.includes(`<p class="pager"><a class="loadmore" href="/p/coverage?limit=80">Load more</a></p>`));
  const second = await pfetch(worker, env, "/p/coverage?limit=80", { cookie });
  assert.ok(second.text.includes(`<p class="pager"><a class="loadmore" href="/p/coverage?limit=120">Load more</a></p>`));
  assert.deepEqual(cardIds(second.text).slice(0, 40), cardIds(first.text), "the cards to append follow this page's own");
  const third = await pfetch(worker, env, "/p/coverage?limit=120", { cookie });
  assert.equal(cardIds(third.text).length, 85);
  assert.doesNotMatch(third.text, /class="pager"|Load more/, "the last page has no pager");
  const lat = await pfetch(worker, env, "/p/coverage?mode=latest", { cookie });
  assert.ok(lat.text.includes(`<p class="pager"><a class="loadmore" href="/p/coverage?mode=latest&amp;limit=80">Load more</a></p>`));
  // Only Load more's paragraph is the pager: the wide-net row and its links are line notes, untouched.
  assert.equal((lat.text.match(/class="pager"/g) || []).length, 1);
});
