// safe-fetch.js: what a typed link may make the Worker request. Made-up hosts; no request leaves the test.
//   SF-1  a page: its text, its last address, the page user agent and no contact address
//   SF-2  each refused kind of address makes no request, as the first address and as a redirect
//   SF-3  a refusal keeps the last address (401, 402, 403, 404, 500), and the body is not read
//   SF-4  limits: redirects, loops, size, time (a body that stalls included), a file that is not text
//   SF-5  never throws
//   SF-6  { pdf: true }: a PDF's bytes, whole or cut at the limit, and a page as before; without it a PDF is refused as before
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";

hookJsonImports();
const { safeFetch, PDF_MAX_BYTES } = await import("../worker/src/safe-fetch.js");
const { PAGE_UA } = await import("../worker/src/excerpt.js");

const page = (body, { status = 200, type = "text/html; charset=utf-8", ...headers } = {}) => new Response(body, { status, headers: { "content-type": type, ...headers } });
const to = (location, status = 302) => new Response(null, { status, headers: location === null ? {} : { location } });
function net(map) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const r = typeof map === "function" ? map(url, calls.length) : map[url];
    if (r === undefined) throw new Error("no such host");
    return typeof r === "function" ? r() : r;
  };
  return { calls, fetchImpl };
}

const REFUSED = {
  "plain http": "http://news.example.com/a", "an IPv4 address": "https://10.0.0.1/a", "the metadata address": "https://169.254.169.254/latest/",
  "a short IPv4 form": "https://2130706433/", "a hex IPv4 form": "https://0x7f000001/", "an IPv6 address": "https://[::1]/", "localhost": "https://localhost/a",
  "a local name": "https://printer.local/", "an internal name": "https://db.internal/", "a home name": "https://router.home.arpa/", "a bare name": "https://intranet/",
  "another port": "https://news.example.com:8443/", "a user name": "https://user:pw@news.example.com/", "a file": "file:///etc/hosts", "script": "javascript:alert(1)",
  "data": "data:text/html,hi", "ftp": "ftp://news.example.com/a", "a trailing dot": "https://localhost./",
};

test("SF-1: a page gives its text and last address; the request carries the page user agent and no contact address", async () => {
  const { calls, fetchImpl } = net({ "https://go.example.com/x": to("https://news.example.com/story?id=2"), "https://news.example.com/story?id=2": page("<title>Synthetic</title>") });
  assert.deepEqual(await safeFetch("https://go.example.com/x", { fetchImpl }), { ok: true, status: 200, url: "https://news.example.com/story?id=2", text: "<title>Synthetic</title>" });
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.init.redirect, "manual");
    assert.deepEqual(Object.keys(c.init.headers).sort(), ["accept", "user-agent"]);
    assert.equal(c.init.headers["user-agent"], PAGE_UA);
    assert.doesNotMatch(c.init.headers["user-agent"], /@/);
  }
  const rel = net({ "https://news.example.com/a": to("/b", 301), "https://news.example.com/b": page("ok") });
  assert.equal((await safeFetch("https://news.example.com/a", rel)).url, "https://news.example.com/b", "a relative redirect");
  const latin = net({ "https://news.example.com/l": page(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), { type: "text/html; charset=iso-8859-1" }) });
  assert.equal((await safeFetch("https://news.example.com/l", latin)).text, "caf\u00e9");
});

test("SF-2: no request is ever made to a refused address, first or later", async () => {
  for (const [name, bad] of Object.entries(REFUSED)) {
    const first = net(() => page("secret"));
    const a = await safeFetch(bad, first);
    assert.equal(a.ok, false, name);
    assert.equal(a.text, "", name);
    assert.ok(a.reason, name);
    assert.equal(first.calls.length, 0, `${name}: no request`);
    const second = net((url, n) => (n === 1 ? to("https://b.example.com/") : n === 2 ? to(bad) : page("secret")));
    const b = await safeFetch("https://a.example.com/", second);
    assert.equal(b.ok, false, `${name} as a redirect`);
    assert.equal(b.url, "https://b.example.com/", `${name}: the last address is the last one allowed`);
    assert.equal(second.calls.length, 2, `${name}: no request to the redirect`);
  }
  for (const bad of ["", "not a link", null, undefined, 42]) assert.equal((await safeFetch(bad, net(() => page("x")))).ok, false);
});

test("SF-3: a paywall or an error keeps the last address and gives no text", async () => {
  for (const status of [401, 402, 403, 404, 429, 500]) {
    const { fetchImpl } = net({ "https://s.example.com/1": to("https://paper.example.com/story"), "https://paper.example.com/story": page("subscribe", { status }) });
    assert.deepEqual(await safeFetch("https://s.example.com/1", { fetchImpl }),
      { ok: false, status, url: "https://paper.example.com/story", text: "", reason: `the site answered ${status}` });
  }
});

test("SF-4: redirects, loops, size, time and files are bounded", async () => {
  const chain = net((url) => { const n = Number(new URL(url).pathname.slice(1)); return n >= 5 ? page("end") : to(`/${n + 1}`); });
  assert.equal((await safeFetch("https://a.example.com/0", chain)).ok, true, "five redirects");
  assert.equal(chain.calls.length, 6);
  const loop = net(() => to("https://a.example.com/"));
  const l = await safeFetch("https://a.example.com/", loop);
  assert.deepEqual([l.ok, l.reason, loop.calls.length], [false, "too many redirects", 6]);
  assert.equal((await safeFetch("https://a.example.com/", net(() => to(null)))).reason, "redirect without an address");

  const big = await safeFetch("https://a.example.com/", { ...net(() => page("x".repeat(5000))), maxBytes: 1000 });
  assert.deepEqual([big.ok, big.text.length], [true, 1000], "a long page keeps its start");

  const never = await safeFetch("https://a.example.com/slow", { fetchImpl: () => new Promise(() => {}), timeoutMs: 20 });
  assert.deepEqual(never, { ok: false, status: 0, url: "https://a.example.com/slow", text: "", reason: "timed out" });
  const stalled = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("half")); } });
  const half = await safeFetch("https://a.example.com/", { fetchImpl: async () => page(stalled), timeoutMs: 20 });
  assert.deepEqual([half.ok, half.reason, half.status], [false, "timed out", 200]);

  for (const r of [page("%PDF-1.7 binary"), page("....", { type: "application/pdf" }), page("....", { type: "image/png" })]) {
    const f = await safeFetch("https://a.example.com/f", net(() => r));
    assert.deepEqual([f.ok, f.status, f.text, f.reason], [false, 200, "", "not a text page"]);
  }
});

test("SF-5: a request that throws is an answer, not an error", async () => {
  assert.deepEqual(await safeFetch("https://gone.example.com/", net({})), { ok: false, status: 0, url: "https://gone.example.com/", text: "", reason: "no answer" });
});

test("SF-6: with { pdf: true } a PDF comes back as bytes, and nothing else changes", async () => {
  const U = "https://files.example.com/deck.pdf", bytes = (n) => { const b = new Uint8Array(n).fill(32); b.set(new TextEncoder().encode("%PDF-1.7\n")); return b; };
  const pdf = (n, type = "application/pdf") => net({ [U]: () => page(bytes(n), { type }) });
  const small = await safeFetch(U, { pdf: true, ...pdf(5000) });
  assert.deepEqual([small.ok, small.url, small.text, small.pdf.length, small.cut], [true, U, "", 5000, false]);
  assert.equal((await safeFetch(U, { pdf: true, ...pdf(5000, "application/octet-stream") })).pdf.length, 5000, "named by its bytes");
  for (const [n, cut] of [[PDF_MAX_BYTES, false], [PDF_MAX_BYTES + 1, true]]) {
    const r = await safeFetch(U, { pdf: true, ...pdf(n) });
    assert.deepEqual([r.pdf.length, r.cut], [PDF_MAX_BYTES, cut], String(n));
  }
  assert.equal((await safeFetch(U, { pdf: true, ...net({ [U]: page("no such thing", { type: "application/pdf" }) }) })).reason, "not a text page");
  assert.deepEqual(await safeFetch(U, pdf(5000)), { ok: false, status: 200, url: U, text: "", reason: "not a text page" });
  // A page: the same answer with and without it, 2 MB at most.
  const P = "https://news.example.com/a", long = "x".repeat(2_100_000);
  const [a, b] = [await safeFetch(P, { pdf: true, ...net({ [P]: page(long) }) }), await safeFetch(P, net({ [P]: page(long) }))];
  assert.deepEqual(a, b);
  assert.equal(a.text.length, 2_000_000);
});
