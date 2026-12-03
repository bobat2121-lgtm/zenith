// A harness for running earnings/earnings.mjs exactly as the earnings routine does, against a local HTTP server that
// either answers from mock routes or hands each request to the Worker (worker.fetch over a test database). Synthetic
// data only (Testco, TST, example.com). Modelled on helpers/grader-cli.js, which it does not change.
//
//   const cli = await earningsCliHarness();
//   const co = cli.checkout({ instructions: "## 4. Coverage format\n..." });   // null: no earnings/EARNINGS.md
//   const r = await cli.runCli(["claim", "12"], { checkout: co, routes });     // or { worker: { fetch, env }, inject }
//   await cli.close();
//
// checkout({ instructions })  a temp checkout: earnings/earnings.mjs and the worker modules it loads (the verifier and
//                             its pure imports), copied from this repo, plus earnings/EARNINGS.md when instructions is a
//                             string. Nothing else: the CLI must run with no build step and no JSON import hook.
// runCli(args, opts)          spawns `node earnings/earnings.mjs ...args` (cwd the checkout, stdin closed) with ZENITH_API
//                             pointing at the local server and, unless opts.env says otherwise, ZENITH_EARNINGS_TOKEN = TOKEN.
//                             opts.routes  { "METHOD /path": answer | (rec) => answer }, answer { status = 200, json } or
//                                          { status, text }, plus optional headers; anything else 404
//                             opts.worker  { fetch, env }: each request goes to fetch(new Request(...), env, ctx) instead
//                             opts.inject  a bearer token the server adds when the request carries no Authorization
//                                          header (the cloud environment's network secret)
//                             opts.env     extra environment (a null value removes the key)
//                             Proxy variables inherited from this process (and NODE_USE_ENV_PROXY) are dropped; instead
//                             HTTPS_PROXY, https_proxy, ALL_PROXY and all_proxy name a local tripwire proxy (with
//                             synthetic credentials) that refuses every CONNECT, so every run also shows that a
//                             loopback API never goes through a proxy. opts.env replaces them (TRIPWIRE_ENV names them).
//                             Returns { code, stdout, stderr, requests, files }: requests as received (method, path,
//                             headers as [name, value] pairs in order, body); files maps every path under
//                             .zenith/earnings/ ("/"-separated) to its text. The run fails when the token appears in
//                             stdout, stderr or any file under .zenith/, or when the tripwire proxy saw a connection.
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, copyFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// A synthetic earnings token (at least 32 characters, as the Worker requires).
export const TOKEN = "syn-earnings-token-0123456789abcdef-cx";
export const CLI_FILES = Object.freeze(["earnings/earnings.mjs", "worker/src/earnings-verify.js", "worker/src/earnings-format.js",
  "worker/src/earnings-detect.js", "worker/src/et.js", "worker/src/quote-match.js", "worker/src/grade-figures.js"]);
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
// The proxy variables the CLI reads for an https API (in its order), and the ones the harness drops from this process.
export const TRIPWIRE_ENV = Object.freeze(["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]);
const INHERITED_PROXY = /^(?:https?_proxy|all_proxy|no_proxy|node_use_env_proxy)$/i;

export async function earningsCliHarness() {
  // The tripwire: a local proxy every run names by default; it refuses whatever it gets, and any connection fails the run.
  let trips = 0;
  const tripwire = createNetServer((sock) => {
    trips++;
    sock.on("error", () => {});
    sock.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
  });
  await new Promise((ok) => tripwire.listen(0, "127.0.0.1", ok));
  const tripUrl = `http://trip:wire@127.0.0.1:${tripwire.address().port}`;
  const requests = [];
  let handler = null;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://local");
    const headers = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push([req.rawHeaders[i].toLowerCase(), req.rawHeaders[i + 1]]);
    requests.push({ method: req.method, path: url.pathname, url: req.url, headers, body: body.toString("utf8") });
    try {
      const out = await handler({ method: req.method, url: req.url, path: url.pathname, headers, body });
      res.writeHead(out.status, out.headers);
      res.end(out.body);
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `harness: ${String(e?.message || e).slice(0, 200)}` }));
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${server.address().port}`;
  const dirs = [];

  function checkout({ instructions = null } = {}) {
    const root = mkdtempSync(join(tmpdir(), "zenith-earnings-cli-"));
    dirs.push(root);
    for (const rel of CLI_FILES) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      copyFileSync(join(REPO, rel), join(root, rel));
    }
    if (typeof instructions === "string") writeFileSync(join(root, "earnings", "EARNINGS.md"), instructions);
    return { root };
  }

  const mockHandler = (routes) => async (rec) => {
    const route = routes[`${rec.method} ${rec.path}`];
    const out = typeof route === "function" ? route(rec) : route || { status: 404, json: { error: "not found" } };
    return { status: out.status || 200, headers: { "content-type": "application/json", ...(out.headers || {}) },
      body: out.text != null ? out.text : JSON.stringify(out.json) };
  };
  const workerHandler = ({ fetch, env }, inject) => async (rec) => {
    const h = new Headers();
    for (const [k, v] of rec.headers) if (k !== "host" && k !== "content-length" && k !== "connection") h.append(k, v);
    if (inject && !h.has("authorization")) h.set("authorization", `Bearer ${inject}`);
    const init = { method: rec.method, headers: h };
    if (rec.method !== "GET" && rec.method !== "HEAD") init.body = rec.body;
    const r = await fetch(new Request(`https://zenith.test${rec.url}`, init), env, { waitUntil() {} });
    return { status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) };
  };

  function files(root) {
    const base = join(root, ".zenith", "earnings");
    const out = {};
    const walk = (rel) => {
      for (const name of readdirSync(join(base, rel)).sort()) {
        const p = rel ? `${rel}/${name}` : name;
        if (statSync(join(base, p)).isDirectory()) walk(p);
        else out[p] = readFileSync(join(base, p), "utf8");
      }
    };
    if (existsSync(base)) walk("");
    return out;
  }
  function allZenith(root) {
    const base = join(root, ".zenith");
    const texts = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p); else texts.push(readFileSync(p, "utf8"));
      }
    };
    if (existsSync(base)) walk(base);
    return texts;
  }

  function runCli(args, { checkout: co, routes = {}, worker = null, inject = null, env: extraEnv = {}, ms = 30000 } = {}) {
    if (!co) throw new Error("runCli needs a checkout");
    handler = worker ? workerHandler(worker, inject) : mockHandler(routes);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ZENITH_/i.test(k) && k !== "NODE_OPTIONS" && !INHERITED_PROXY.test(k)));
    Object.assign(env, { ZENITH_API: api, ZENITH_EARNINGS_TOKEN: TOKEN });
    for (const k of TRIPWIRE_ENV) env[k] = tripUrl;
    for (const [k, v] of Object.entries(extraEnv)) { if (v == null) delete env[k]; else env[k] = v; }
    const from = requests.length;
    const tripsFrom = trips;
    return new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [join(co.root, "earnings", "earnings.mjs"), ...args], { cwd: co.root, env, stdio: ["ignore", "pipe", "pipe"] });
      const out = [], err = [];
      let killed = null;
      const timer = setTimeout(() => { killed = new Error(`the earnings CLI did not exit within ${ms} ms`); p.kill("SIGKILL"); }, ms);
      p.stdout.on("data", (d) => out.push(d));
      p.stderr.on("data", (d) => err.push(d));
      p.on("error", (e) => { clearTimeout(timer); reject(e); });
      p.on("close", (code) => {
        clearTimeout(timer);
        if (killed) return reject(killed);
        const stdout = Buffer.concat(out).toString("utf8");
        const stderr = Buffer.concat(err).toString("utf8");
        if (stdout.includes(TOKEN) || stderr.includes(TOKEN)) return reject(new Error("the earnings CLI printed the token"));
        if (allZenith(co.root).some((t) => t.includes(TOKEN))) return reject(new Error("the earnings CLI wrote the token"));
        if (trips !== tripsFrom) return reject(new Error("the earnings CLI connected to the tripwire proxy"));
        if ([stdout, stderr].some((s) => s.includes("trip:wire"))) return reject(new Error("the earnings CLI printed the proxy URL"));
        resolve({ code, stdout, stderr, requests: requests.slice(from), files: files(co.root) });
      });
    });
  }

  async function close() {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    await new Promise((ok) => tripwire.close(ok));
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return { api, checkout, runCli, close };
}

// --- The verifier's synthetic Testco fixtures as stored earnings rows -----------------------------------
// test/fixtures/earnings/verify/: a release with an "in thousands" table, a call transcript, and a remarks text of
// another company (entity check failed), with good coverage and aux summaries for both stages.
const VERIFY = new URL("../fixtures/earnings/verify/", import.meta.url);
export const verifyFixture = (name) => JSON.parse(readFileSync(new URL(name, VERIFY), "utf8"));
export const VERIFY_CLAIM = verifyFixture("claim.json");
export const VERIFY_TEXTS = VERIFY_CLAIM.texts.map(({ file, ...t }) => ({ ...t, body: readFileSync(new URL(file, VERIFY), "utf8") }));

// One stored text of the verify set (kind release | transcript | remarks) for an event, through the raw handle.
// over: column overrides (e.g. { source: "edgar", entity_ok: 1 } to store the transcript body as prepared remarks).
export function addVerifyText(d, eventId, kind, over = {}, { fetchedAt = "2026-03-18T15:00:00.000Z" } = {}) {
  const db = d?.db ?? d;
  const t = VERIFY_TEXTS.find((x) => x.kind === kind);
  const row = { universe_id: "u1", event_id: eventId, kind: t.kind, trust: t.trust, source: t.source, pipeline: null, item_id: null, url: t.url,
    title: null, fetched_at: fetchedAt, entity_ok: t.entity_ok, ...over };
  const body = over.body ?? t.body;
  return Number(db.prepare(`INSERT INTO earnings_texts (universe_id, event_id, kind, trust, source, pipeline, item_id, url, title, fetched_at, sha256,
      full_chars, chars, bytes, truncated, entity_ok, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
    .run(row.universe_id, row.event_id, row.kind, row.trust, row.source, row.pipeline, row.item_id, row.url, row.title, row.fetched_at,
      sha256(body), body.length, body.length, Buffer.byteLength(body), row.entity_ok, body).lastInsertRowid);
}

// A watch and a released FY2026Q3 event for the verify set; texts: the kinds to store now (default: release and the
// other company's remarks, i.e. what a first take sees). -> { watch, event, texts: { kind: id } }
export function seedVerifyEvent(d, { pipeline = "coverage", subject = "TST", ticker = "TST", transcriptSource = "stockanalysis:tst",
  releaseAt = "2026-03-18T14:00:00.000Z", kinds = ["release", "remarks"], now = "2026-03-18T14:00:00.000Z" } = {}) {
  const db = d?.db ?? d;
  const watch = Number(db.prepare(`INSERT INTO earnings_watch (universe_id, pipeline, subject, display_name, ticker, cik, source_keys_json, aliases_json,
      ir_hosts_json, transcript_source, created_at, updated_at) VALUES ('u1', ?, ?, 'Testco Corp.', ?, NULL, '["syn_tst"]', '["Testco"]', '[]', ?, ?, ?)`)
    .run(pipeline, subject, ticker, transcriptSource, now, now).lastInsertRowid);
  const event = Number(db.prepare(`INSERT INTO earnings_events (universe_id, watch_id, pipeline, subject, period_key, period_label, state, release_at,
      ingested_at, release_text_at, call_at, call_at_source, created_at, updated_at) VALUES ('u1', ?, ?, ?, 'FY2026Q3', 'third quarter 2026', 'released',
      ?, ?, ?, ?, 'release', ?, ?)`)
    .run(watch, pipeline, subject, releaseAt, releaseAt, releaseAt, new Date(Date.parse(releaseAt) + 90 * 60_000).toISOString(), now, now).lastInsertRowid);
  const texts = {};
  for (const k of kinds) texts[k] = addVerifyText(d, event, k);
  return { watch, event, texts };
}
// A verify-set summary for an event: the fixture with its event_id replaced.
export function verifySummaryFor(name, eventId) {
  return { ...verifyFixture(name), event_id: eventId };
}
