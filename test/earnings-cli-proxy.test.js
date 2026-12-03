// The earnings CLI through the cloud environment's proxy (earnings/earnings.mjs: proxyFor, noProxyMatch, the CONNECT
// tunnel, exchangeOver), spawned exactly as the routine runs it (test/helpers/earnings-cli.js), against local fake proxies.
// Synthetic hosts only (api.example.com, *.example.invalid, 127.0.0.1) and no certificate or key material: a tunnelled
// TLS session is never completed here (the live smoke run covers that), so the HTTP exchange that follows the handshake
// is tested over a plain loopback socket (EPX-9).
//  EPX-1 proxyFor / noProxyMatch: the variables and their order, NO_PROXY forms, loopback never, unsupported schemes.
//  EPX-2 the CONNECT carries only the target authority, Host and Proxy-Authorization; a 407 is proxy_connect_407; neither
//        the token nor the proxy URL or its credentials show anywhere. EPX-3 a tunnel that closes or carries garbage: a
//        tls_ error, no hang. EPX-4 a silent proxy: proxy_timeout; a silent tunnel: tls_timeout; a refused port.
//  EPX-5 NO_PROXY bypasses the proxy (and only for the hosts it names), with no DNS lookup. EPX-6 a loopback API never
//        uses the proxy. EPX-7 https:// and socks proxy URLs: proxy_unsupported. EPX-8 no proxy variables: the fetch
//        path, the same lines. EPX-9 exchangeOver over a plain socket: the request, the answer, redirects refused, the
//        body cap, the timeout, Content-Encoding decoded or refused. EPX-10 a TLS setup that throws at once: a tls_ line,
//        the tunnel closed, no hang.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createNetServer, connect as netConnect } from "node:net";
import { randomBytes } from "node:crypto";
import { gzipSync, deflateSync, brotliCompressSync } from "node:zlib";
import { earningsCliHarness, TOKEN, TRIPWIRE_ENV } from "./helpers/earnings-cli.js";
import { proxyFor, noProxyMatch, exchangeOver } from "../earnings/earnings.mjs";

const cli = await earningsCliHarness();
after(() => cli.close());

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const API = "https://api.example.com";
// The CLI's proxy variables, all replaced: url in HTTPS_PROXY (or in another one), the rest removed.
const proxyEnv = (url, name = "HTTPS_PROXY") => Object.fromEntries(TRIPWIRE_ENV.map((k) => [k, k === name ? url : null]));
const FAST = { ZENITH_EARNINGS_TEST_TIMEOUTS: "4000,8000" };
const CLAIM_OK = { "POST /v1/earnings/claim": { json: { nothing_due: true } } };

// A fake proxy on 127.0.0.1: it records every connection's raw bytes and its request head, then behaves as told.
async function fakeProxy(behave) {
  const conns = [];
  const sockets = new Set();
  const server = createNetServer((sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
    sock.on("error", () => {});
    const rec = { raw: Buffer.alloc(0), head: null };
    conns.push(rec);
    sock.on("data", (d) => {
      rec.raw = Buffer.concat([rec.raw, d]);
      if (rec.head !== null) return;
      const i = rec.raw.indexOf("\r\n\r\n");
      if (i < 0) return;
      rec.head = rec.raw.subarray(0, i).toString("latin1");
      behave(sock, rec);
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  return {
    conns, port,
    url: (cred = "user:pass") => `http://${cred ? `${cred}@` : ""}127.0.0.1:${port}`,
    close: async () => { for (const s of sockets) s.destroy(); await new Promise((ok) => server.close(ok)); },
  };
}
const answer407 = (sock) => sock.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="syn"\r\nContent-Length: 0\r\n\r\n');
const tunnelThenClose = (sock) => sock.end("HTTP/1.1 200 Connection established\r\n\r\n");
const tunnelThenGarbage = (sock) => sock.write("HTTP/1.1 200 Connection established\r\n\r\nHTTP/1.1 500 this is not TLS\r\n\r\n");
const tunnelThenSilent = (sock) => sock.write("HTTP/1.1 200 Connection established\r\n\r\n");
const silent = () => {};

// Nothing in a printed line may carry the token, the proxy URL or its credentials (plain or encoded).
function noLeak(r, url) {
  for (const s of [r.stdout, r.stderr]) {
    for (const bad of [TOKEN, url, "user:pass", b64("user:pass")]) assert.ok(!s.includes(bad), `printed ${bad === TOKEN ? "the token" : "proxy credentials"}`);
  }
}

// --- EPX-1 --------------------------------------------------------------------------------------------
test("EPX-1: proxyFor: HTTPS_PROXY, https_proxy, ALL_PROXY, all_proxy in that order; credentials become Proxy-Authorization", () => {
  const P = "http://user:pass@127.0.0.1:3128";
  assert.deepEqual(proxyFor(API, {}), null);
  assert.deepEqual(proxyFor(API, { HTTPS_PROXY: P }), { host: "127.0.0.1", port: 3128, auth: `Basic ${b64("user:pass")}` });
  assert.deepEqual(proxyFor(API, { HTTPS_PROXY: "http://127.0.0.1:3128" }), { host: "127.0.0.1", port: 3128, auth: null });
  assert.deepEqual(proxyFor(API, { HTTPS_PROXY: "http://proxy.example.com" }), { host: "proxy.example.com", port: 80, auth: null });
  assert.deepEqual(proxyFor(API, { HTTPS_PROXY: "127.0.0.1:3128" }), { host: "127.0.0.1", port: 3128, auth: null }, "no scheme: http");
  assert.deepEqual(proxyFor(API, { HTTPS_PROXY: "http://us%40er:p%3Ass@[::1]:3128/" }), { host: "::1", port: 3128, auth: `Basic ${b64("us@er:p:ss")}` });
  const order = { HTTPS_PROXY: "http://a.example.com:1", https_proxy: "http://b.example.com:2", ALL_PROXY: "http://c.example.com:3", all_proxy: "http://d.example.com:4" };
  const hostOf = (env) => proxyFor(API, env)?.host ?? null;
  assert.equal(hostOf(order), "a.example.com");
  assert.equal(hostOf({ ...order, HTTPS_PROXY: "  " }), "b.example.com");
  assert.equal(hostOf({ ...order, HTTPS_PROXY: "", https_proxy: "" }), "c.example.com");
  assert.equal(hostOf({ all_proxy: "http://d.example.com:4" }), "d.example.com");
  assert.equal(hostOf({ HTTP_PROXY: "http://e.example.com:5", http_proxy: "http://e.example.com:5" }), null, "HTTP_PROXY is not for an https target");
  // Unsupported or unparsable proxy URLs: a code, never the URL.
  for (const bad of ["https://user:pass@127.0.0.1:3129", "socks5://user:pass@127.0.0.1:1080", "socks5h://127.0.0.1:1080", "socks4://127.0.0.1:1080", "ftp://127.0.0.1"]) {
    assert.deepEqual(proxyFor(API, { HTTPS_PROXY: bad }), { error: "proxy_unsupported" }, bad);
  }
  for (const bad of ["http://user:pass@[bad:3128", "http://us%zzer:pass@127.0.0.1:3128"]) assert.deepEqual(proxyFor(API, { HTTPS_PROXY: bad }), { error: "proxy_invalid" }, bad);
  // A loopback API (the only plain-http one apiBase allows) never uses a proxy.
  for (const local of ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787", "https://127.0.0.1:8787", "https://LOCALHOST", "https://[::1]"]) {
    assert.equal(proxyFor(local, { HTTPS_PROXY: P, ALL_PROXY: P }), null, local);
  }
});

test("EPX-1: noProxyMatch: exact host, .domain, *.domain, domain suffix, host:port, IPs, \"*\"; nothing else", () => {
  const yes = [["api.example.com", 443], ["API.Example.COM", 443], [".example.com", 443], ["*.example.com", 443], ["example.com", 443], ["example.com.", 443],
    ["*", 443], [" other.example.org , api.example.com ", 443], ["other.example.org api.example.com", 443], ["api.example.com:443", 443],
    ["example.com:8443", 8443]];
  for (const [list, port] of yes) assert.equal(noProxyMatch(list, "api.example.com", port), true, `${list} :${port}`);
  const no = [["", 443], [null, 443], ["badexample.com", 443], [".badexample.com", 443], ["example.org", 443], ["api.example.com:8443", 443],
    ["com.example", 443], ["*example.com", 443], ["api.example.com.evil", 443]];
  for (const [list, port] of no) assert.equal(noProxyMatch(list, "api.example.com", port), false, `${list} :${port}`);
  assert.equal(noProxyMatch("example.com", "badexample.com", 443), false);
  assert.equal(noProxyMatch("203.0.113.7", "203.0.113.7", 443), true);
  assert.equal(noProxyMatch("113.7", "203.0.113.7", 443), false, "no suffix match on an IP");
  assert.equal(noProxyMatch("[2001:db8::1]:443", "[2001:db8::1]", 443), true);
  assert.equal(noProxyMatch("2001:db8::1", "[2001:db8::1]", 443), true);
  assert.equal(noProxyMatch("[2001:db8::1]:8443", "[2001:db8::1]", 443), false);
  // Through proxyFor: NO_PROXY first, then no_proxy.
  const P = { HTTPS_PROXY: "http://127.0.0.1:3128" };
  assert.equal(proxyFor(API, { ...P, NO_PROXY: ".example.com" }), null);
  assert.equal(proxyFor(API, { ...P, no_proxy: "api.example.com" }), null);
  assert.equal(proxyFor(API, { ...P, NO_PROXY: "*" }), null);
  assert.equal(proxyFor("https://api.example.com:8443", { ...P, NO_PROXY: "api.example.com:443" })?.host, "127.0.0.1");
  assert.equal(proxyFor(API, { ...P, NO_PROXY: "example.org" })?.host, "127.0.0.1");
});

// --- EPX-2 --------------------------------------------------------------------------------------------
test("EPX-2: one CONNECT api.example.com:443 with only Host and Proxy-Authorization; 407 -> API ERROR 0: unreachable (proxy_connect_407), exit 3, nothing leaks", async () => {
  const px = await fakeProxy(answer407);
  try {
    const co = cli.checkout({ instructions: null });
    const runs = [[{}, "user:pass"], [{ ZENITH_EARNINGS_TOKEN: null }, "user:pass"], [{ NODE_DEBUG: "http,net,tls" }, "user:pass"], [{}, null]];
    for (const [extra, cred] of runs) {
      const from = px.conns.length;
      const url = px.url(cred);
      const r = await cli.runCli(["claim", "12"], { checkout: co, env: { ...proxyEnv(url), ZENITH_API: API, ...FAST, ...extra }, routes: CLAIM_OK });
      const label = JSON.stringify({ extra, cred });
      assert.equal(r.code, 3, label);
      assert.equal(r.stdout, "API ERROR 0: unreachable (proxy_connect_407)\n", label);
      if (!extra.NODE_DEBUG) assert.equal(r.stderr, "", label);
      noLeak(r, url);
      assert.equal(r.requests.length, 0, "the API itself got nothing");
      assert.deepEqual(r.files, {}, "nothing written");
      const conns = px.conns.slice(from);
      assert.equal(conns.length, 1, label);
      const { raw, head } = conns[0];
      const text = raw.toString("latin1");
      assert.equal((text.match(/CONNECT /g) || []).length, 1, "exactly one CONNECT");
      assert.equal(raw.length, Buffer.byteLength(head, "latin1") + 4, "nothing sent after the CONNECT head");
      const [first, ...fields] = head.split("\r\n");
      assert.equal(first, "CONNECT api.example.com:443 HTTP/1.1");
      const want = [["host", "api.example.com:443"]];
      if (cred) want.push(["proxy-authorization", `Basic ${b64(cred)}`]);
      assert.deepEqual(fields.map((f) => { const i = f.indexOf(":"); return [f.slice(0, i).toLowerCase(), f.slice(i + 1).trim()]; }), want, label);
      assert.ok(!text.includes(TOKEN), "no token bytes in the CONNECT");
      assert.doesNotMatch(text, /^authorization:|bearer/im);
      assert.ok(!text.includes("user:pass"), "credentials only base64-encoded in Proxy-Authorization");
    }
  } finally { await px.close(); }
});

// --- EPX-3 / EPX-4 --------------------------------------------------------------------------------------
test("EPX-3: a tunnel that closes or carries garbage gives a tls_ error line and exit 3, without waiting for a timeout", async () => {
  const co = cli.checkout({ instructions: null });
  for (const behave of [tunnelThenClose, tunnelThenGarbage]) {
    const px = await fakeProxy(behave);
    try {
      const r = await cli.runCli(["claim"], { checkout: co, env: { ...proxyEnv(px.url()), ZENITH_API: API, ...FAST }, ms: 20000 });
      assert.equal(r.code, 3, behave.name);
      assert.match(r.stdout, /^API ERROR 0: unreachable \(tls_(?!timeout\))[A-Za-z0-9_]+\)\n$/, behave.name);
      assert.equal(r.stderr, "");
      noLeak(r, px.url());
      assert.equal(px.conns.length, 1);
      assert.ok(!px.conns[0].raw.includes(TOKEN), "the token never reached the proxy");
    } finally { await px.close(); }
  }
});

test("EPX-4: a silent proxy gives proxy_timeout, a silent tunnel tls_timeout, a refused proxy port proxy_ECONNREFUSED", async () => {
  const co = cli.checkout({ instructions: null });
  for (const [behave, code] of [[silent, "proxy_timeout"], [tunnelThenSilent, "tls_timeout"]]) {
    const px = await fakeProxy(behave);
    try {
      const t0 = Date.now();
      const r = await cli.runCli(["claim"], { checkout: co, env: { ...proxyEnv(px.url()), ZENITH_API: API, ZENITH_EARNINGS_TEST_TIMEOUTS: "500,3000" }, ms: 20000 });
      assert.equal(r.code, 3);
      assert.equal(r.stdout, `API ERROR 0: unreachable (${code})\n`);
      assert.ok(Date.now() - t0 >= 450, "it waited for the connect timeout");
      noLeak(r, px.url());
    } finally { await px.close(); }
  }
  const dead = await fakeProxy(silent);
  const deadUrl = dead.url();
  await dead.close();
  const r = await cli.runCli(["claim"], { checkout: co, env: { ...proxyEnv(deadUrl), ZENITH_API: API, ZENITH_EARNINGS_TEST_TIMEOUTS: "15000,20000" }, ms: 25000 });
  assert.equal(r.code, 3);
  assert.equal(r.stdout, "API ERROR 0: unreachable (proxy_ECONNREFUSED)\n");
  noLeak(r, deadUrl);
});

// --- EPX-5 / EPX-6 --------------------------------------------------------------------------------------
test("EPX-5: NO_PROXY (\"*\", the host, host:port, no_proxy) bypasses the proxy end to end, with no DNS lookup; other lists do not", async () => {
  const px = await fakeProxy(answer407);
  const gone = await fakeProxy(silent);
  const port = gone.port;
  await gone.close();
  try {
    const co = cli.checkout({ instructions: null });
    // The bypassed target is an IP literal the CLI does not treat as loopback, at a closed local port: the direct path
    // fails at once (ECONNREFUSED) without a DNS lookup, so a sandbox with slow or blocked DNS cannot stall this test.
    // The name forms (.domain, *.domain, domain suffix) go through the same proxyFor decision, tested table-wise in EPX-1.
    const direct = `https://0.0.0.0:${port}`;
    for (const [name, list] of [["NO_PROXY", "*"], ["NO_PROXY", "0.0.0.0"], ["no_proxy", `other.invalid, 0.0.0.0:${port}`]]) {
      const r = await cli.runCli(["claim"], { checkout: co, env: { ...proxyEnv(px.url()), ZENITH_API: direct, [name]: list, ...FAST } });
      assert.equal(r.code, 3, list);
      assert.match(r.stdout, /^API ERROR 0: unreachable \((?!proxy_|tls_)[A-Za-z_]+\)\n$/, list);
      assert.equal(px.conns.length, 0, `${name}=${list}: the proxy saw no connection`);
      noLeak(r, px.url());
    }
    // Lists that do not name the target: through the proxy (which answers 407 itself, so the target is never looked up).
    for (const [target, list, authority] of [[direct, `0.0.0.0:${port === 1 ? 2 : 1}`, `0.0.0.0:${port}`], [direct, "0.0.0.1", `0.0.0.0:${port}`],
      ["https://api.example.invalid", "example.invalid:8443", "api.example.invalid:443"], ["https://api.example.invalid", "badexample.invalid", "api.example.invalid:443"],
      ["https://api.example.invalid", ".other.invalid", "api.example.invalid:443"], ["https://api.example.invalid", "api.example.com", "api.example.invalid:443"]]) {
      const from = px.conns.length;
      const r = await cli.runCli(["claim"], { checkout: co, env: { ...proxyEnv(px.url()), ZENITH_API: target, NO_PROXY: list, ...FAST } });
      assert.equal(r.stdout, "API ERROR 0: unreachable (proxy_connect_407)\n", list);
      assert.equal(px.conns.length, from + 1, `${list}: through the proxy`);
      assert.equal(px.conns[from].head.split("\r\n")[0], `CONNECT ${authority} HTTP/1.1`);
    }
  } finally { await px.close(); }
});

test("EPX-6: a loopback API never goes through the proxy, from any variable, with no NO_PROXY at all", async () => {
  const px = await fakeProxy(answer407);
  try {
    const co = cli.checkout({ instructions: null });
    for (const name of TRIPWIRE_ENV) {
      const r = await cli.runCli(["claim"], { checkout: co, env: { ...proxyEnv(px.url(), name), NO_PROXY: null, no_proxy: null }, routes: CLAIM_OK });
      assert.equal(r.code, 0, name);
      assert.equal(r.stdout, "NOTHING DUE\n");
      assert.equal(r.requests.length, 1);
      assert.deepEqual(r.requests[0].headers.filter(([k]) => k === "authorization"), [["authorization", `Bearer ${TOKEN}`]]);
    }
    assert.equal(px.conns.length, 0);
  } finally { await px.close(); }
  // (Every other run of this harness, ECLI-1 to ECLI-6 included, has a tripwire proxy in all four variables.)
});

// --- EPX-7 / EPX-8 --------------------------------------------------------------------------------------
test("EPX-7: an https:// or socks proxy URL gives API ERROR 0: unreachable (proxy_unsupported), with no connection and no URL printed", async () => {
  const listener = await fakeProxy(answer407);
  try {
    const co = cli.checkout({ instructions: null });
    for (const [name, url] of [["HTTPS_PROXY", `https://user:pass@127.0.0.1:${listener.port}`], ["HTTPS_PROXY", `socks5://user:pass@127.0.0.1:${listener.port}`],
      ["ALL_PROXY", `socks5h://user:pass@127.0.0.1:${listener.port}`], ["https_proxy", `socks4://user:pass@127.0.0.1:${listener.port}`]]) {
      const r = await cli.runCli(["claim", "12"], { checkout: co, env: { ...proxyEnv(url, name), ZENITH_API: API } });
      assert.equal(r.code, 3, url);
      assert.equal(r.stdout, "API ERROR 0: unreachable (proxy_unsupported)\n", url);
      assert.equal(r.stderr, "");
      noLeak(r, url);
    }
    const bad = await cli.runCli(["claim"], { checkout: co, env: { ...proxyEnv("http://user:pass@[bad:1"), ZENITH_API: API } });
    assert.equal(bad.stdout, "API ERROR 0: unreachable (proxy_invalid)\n");
    noLeak(bad, "http://user:pass@[bad:1");
    assert.equal(listener.conns.length, 0);
  } finally { await listener.close(); }
});

test("EPX-8: with no proxy variable at all, the fetch path: the same lines as before", async () => {
  const co = cli.checkout({ instructions: null });
  const none = { ...proxyEnv(null), NO_PROXY: null, no_proxy: null };
  const ok = await cli.runCli(["claim"], { checkout: co, env: none, routes: CLAIM_OK });
  assert.equal(ok.stdout, "NOTHING DUE\n");
  assert.deepEqual(ok.requests[0].headers.filter(([k]) => k === "authorization"), [["authorization", `Bearer ${TOKEN}`]]);
  const e401 = await cli.runCli(["claim"], { checkout: co, env: none, routes: { "POST /v1/earnings/claim": { status: 401, json: { error: "unauthorized" } } } });
  assert.equal(e401.code, 3);
  assert.equal(e401.stdout, "API ERROR 401: unauthorized\n");
  const rd = await cli.runCli(["claim"], { checkout: co, env: none, routes: { "POST /v1/earnings/claim": { status: 302, headers: { location: "http://127.0.0.1:9/x" }, json: {} } } });
  assert.equal(rd.stdout, "API ERROR 0: redirect refused\n");
  const dead = await fakeProxy(silent);
  const port = dead.port;
  await dead.close();
  const u = await cli.runCli(["claim"], { checkout: co, env: { ...none, ZENITH_API: `http://127.0.0.1:${port}` } });
  assert.match(u.stdout, /^API ERROR 0: unreachable \(ECONNREFUSED\)\n$/);
});

// --- EPX-9 --------------------------------------------------------------------------------------------
// exchangeOver is the step after the TLS handshake; here its socket is a plain loopback connection to a local server.
async function plainServer(handler) {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push([req.rawHeaders[i].toLowerCase(), req.rawHeaders[i + 1]]);
    seen.push({ method: req.method, url: req.url, headers, body: Buffer.concat(chunks).toString("utf8") });
    handler(req, res);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  const socket = () => new Promise((ok, no) => { const c = netConnect(port, "127.0.0.1", () => ok(c)); c.on("error", no); });
  return { seen, socket, close: async () => { server.closeAllConnections(); await new Promise((ok) => server.close(ok)); } };
}
const REQ = { method: "POST", host: "api.example.com", path: "/v1/earnings/claim",
  headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ event_id: 12 }) };

test("EPX-9: exchangeOver sends the request with its headers and body and returns the status and the whole body", async () => {
  const big = JSON.stringify({ error: "unauthorized", pad: "x".repeat(300_000) });
  let answer = (res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"nothing_due":true}'); };
  const srv = await plainServer((req, res) => answer(res));
  try {
    assert.deepEqual(await exchangeOver(await srv.socket(), REQ), { status: 200, text: '{"nothing_due":true}' });
    const s = srv.seen[0];
    assert.equal(s.method, "POST");
    assert.equal(s.url, "/v1/earnings/claim");
    assert.equal(s.body, '{"event_id":12}');
    const h = Object.fromEntries(s.headers);
    assert.equal(h.host, "api.example.com");
    assert.equal(h.authorization, `Bearer ${TOKEN}`);
    assert.equal(h["content-type"], "application/json");
    assert.equal(h["content-length"], "15");
    assert.equal(h["accept-encoding"], "identity", "a plain answer is asked for");
    assert.equal(s.headers.filter(([k]) => k === "host").length, 1);
    // A chunked answer in pieces, and an error status, come back whole.
    answer = (res) => { res.writeHead(401, { "content-type": "application/json" }); for (let i = 0; i < big.length; i += 65_536) res.write(big.slice(i, i + 65_536)); res.end(); };
    assert.deepEqual(await exchangeOver(await srv.socket(), REQ), { status: 401, text: big });
    assert.equal(srv.seen.length, 2);
  } finally { await srv.close(); }
});

test("EPX-9: exchangeOver refuses every redirect without following it, caps the body, times out, and reports a closed connection", async () => {
  let answer = null;
  const srv = await plainServer((req, res) => answer(res));
  try {
    for (const status of [301, 302, 303, 307, 308]) {
      answer = (res) => { res.writeHead(status, { location: "https://elsewhere.example.com/steal" }); res.end(); };
      const n = srv.seen.length;
      assert.deepEqual(await exchangeOver(await srv.socket(), REQ), { error: "redirect refused" }, String(status));
      assert.equal(srv.seen.length, n + 1, "one request, nothing followed");
    }
    answer = (res) => { res.writeHead(200, { "content-length": "5000" }); res.end("y".repeat(5000)); };
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, maxBytes: 1000 }), { error: "response too large" });
    answer = (res) => { res.writeHead(200); for (let i = 0; i < 5; i++) res.write("z".repeat(1000)); res.end(); };
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, maxBytes: 1000 }), { error: "response too large" });
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, maxBytes: 5000 }), { status: 200, text: "z".repeat(5000) });
    answer = () => {};
    const t0 = Date.now();
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, ms: 300 }), { error: "unreachable (timeout)" });
    assert.ok(Date.now() - t0 < 5000);
    answer = (res) => res.socket.destroy();
    const closed = await exchangeOver(await srv.socket(), { ...REQ, ms: 5000 });
    assert.match(closed.error, /^unreachable \((?!timeout\))[A-Za-z0-9_]+\)$/);
    // A header value Node refuses: the code only, never the value.
    const bad = await exchangeOver(await srv.socket(), { ...REQ, headers: { ...REQ.headers, authorization: `Bearer ${TOKEN}\r\nx-injected: 1` } });
    assert.deepEqual(bad, { error: "unreachable (ERR_INVALID_CHAR)" });
  } finally { await srv.close(); }
});

test("EPX-9: a Content-Encoding answer (gzip, x-gzip, deflate, br) is decoded within the cap; a corrupt, cut or unknown one is an error", async () => {
  let answer = null;
  const srv = await plainServer((req, res) => answer(res));
  // The encoded body written in pieces (chunked), under the given Content-Encoding.
  const encoded = (status, enc, buf) => (res) => {
    res.writeHead(status, { "content-type": "application/json", "content-encoding": enc });
    for (let i = 0; i < buf.length; i += 4096) res.write(buf.subarray(i, i + 4096));
    res.end();
  };
  try {
    const json = JSON.stringify({ nothing_due: true, pad: "q".repeat(200_000) });
    for (const [enc, pack] of [["gzip", gzipSync], ["x-gzip", gzipSync], [" GZip ", gzipSync], ["deflate", deflateSync], ["br", brotliCompressSync], ["identity", (s) => Buffer.from(s)]]) {
      answer = encoded(200, enc, pack(json));
      assert.deepEqual(await exchangeOver(await srv.socket(), REQ), { status: 200, text: json }, enc);
    }
    answer = encoded(401, "gzip", gzipSync('{"error":"unauthorized"}'));
    assert.deepEqual(await exchangeOver(await srv.socket(), REQ), { status: 401, text: '{"error":"unauthorized"}' });
    assert.ok(srv.seen.every((s) => s.headers.some(([k, v]) => k === "accept-encoding" && v === "identity")));
    // The cap holds for the decoded size (a small body that inflates past it) and for the encoded size.
    answer = encoded(200, "gzip", gzipSync("z".repeat(50_000)));
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, maxBytes: 1000 }), { error: "response too large" });
    answer = encoded(200, "br", brotliCompressSync("z".repeat(50_000)));
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, maxBytes: 1000 }), { error: "response too large" });
    answer = encoded(200, "gzip", randomBytes(5000));
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, maxBytes: 1000 }), { error: "response too large" });
    answer = encoded(200, "gzip", gzipSync("z".repeat(1000)));
    assert.deepEqual(await exchangeOver(await srv.socket(), { ...REQ, maxBytes: 1000 }), { status: 200, text: "z".repeat(1000) });
    // Not gzip at all, or cut off part-way: an error, no hang.
    answer = encoded(200, "gzip", Buffer.from("this is not gzip"));
    assert.match((await exchangeOver(await srv.socket(), { ...REQ, ms: 5000 })).error, /^unreachable \(decode_[A-Za-z0-9_]+\)$/);
    const half = gzipSync(json);
    answer = (res) => { res.writeHead(200, { "content-encoding": "gzip" }); res.write(half.subarray(0, half.length >> 1)); setTimeout(() => res.socket.destroy(), 50); };
    assert.match((await exchangeOver(await srv.socket(), { ...REQ, ms: 5000 })).error, /^unreachable \((?!timeout\))[A-Za-z0-9_]+\)$/);
    answer = (res) => { res.writeHead(200, { "content-length": String(half.length >> 1), "content-encoding": "gzip" }); res.end(half.subarray(0, half.length >> 1)); };
    assert.match((await exchangeOver(await srv.socket(), { ...REQ, ms: 5000 })).error, /^unreachable \((?!timeout\))[A-Za-z0-9_]+\)$/, "complete but truncated gzip");
    // Anything else is refused by name, never decoded or passed on as text.
    for (const enc of ["compress", "zstd", "gzip, br", "constructor", "x-unknown"]) {
      answer = encoded(200, enc, gzipSync(json));
      assert.deepEqual(await exchangeOver(await srv.socket(), REQ), { error: "unreachable (encoding_unsupported)" }, enc);
    }
  } finally { await srv.close(); }
});

// --- EPX-10 -------------------------------------------------------------------------------------------
test("EPX-10: tls.connect throwing at once (no usable cipher) gives a tls_ line and exit 3 without waiting, and closes the tunnel", async () => {
  const px = await fakeProxy(tunnelThenSilent);
  try {
    const co = cli.checkout({ instructions: null });
    const t0 = Date.now();
    // Long timeouts: the run must end on the error itself, not on a timer (and the silent tunnel never closes by itself).
    const r = await cli.runCli(["claim", "12"], { checkout: co, env: { ...proxyEnv(px.url()), ZENITH_API: API, ZENITH_EARNINGS_TEST_TIMEOUTS: "15000,20000",
      NODE_OPTIONS: "--tls-cipher-list=no-such-cipher" }, ms: 25000 });
    assert.equal(r.code, 3);
    assert.match(r.stdout, /^API ERROR 0: unreachable \(tls_(?!timeout\))[A-Za-z0-9_]+\)\n$/);
    assert.equal(r.stderr, "");
    assert.ok(Date.now() - t0 < 12000, "it did not wait for a timeout");
    noLeak(r, px.url());
    assert.equal(px.conns.length, 1);
    assert.ok(!px.conns[0].raw.includes(TOKEN), "the token never reached the proxy");
  } finally { await px.close(); }
});
