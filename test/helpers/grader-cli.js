// A harness for running grader/zenith.mjs exactly as the routine does, against a local mock of
// the zenith-core API, and turning everything the CLI did into stable text. Synthetic data only.
//
//   const cli = await cliHarness();
//   const co = cli.checkout({ extra: ["worker/src/some-module.js"] });
//   const r = await cli.runCli(["claim", "20"], { checkout: co, routes, files, env });
//   await cli.close();
//
// checkout({ extra })  a temp checkout: copies of grader/zenith.mjs (and its grader/aux-lines.mjs) and scripts/rubric-hash.mjs, a
//                      synthetic rubric/ (core, sheets TST and TS2, peers), worker/src/covered.json,
//                      plus each repo-relative path in `extra` (copied from this repo). Only these
//                      files are copied: a module the CLI loads goes in `extra` (or is absent on
//                      purpose). The rubric loader reads companies/<TICKER>.md only, so TS-2.md is
//                      not loaded ("-" is in no ticker): a replay checkout holds the TST sheet
//                      alone, and the recorded rubric version and replay state files keep their bytes.
// runCli(args, opts)   spawns `node grader/zenith.mjs ...args` with cwd the temp checkout and a
//                      fixed ZENITH_API, ZENITH_GRADER_TOKEN, ZENITH_RUN_ID and ZENITH_MODEL.
//                      opts.routes  { "METHOD /path": answer | (rec) => answer }, answer
//                                   { status = 200, json } or { status, text }; anything else 404
//                      opts.files   { "<path in the checkout>": string | value (written as JSON) },
//                                   placed before the run (state files under .zenith/, grade files)
//                      opts.env     extra environment (a null value removes the key)
//                      opts.ms      time limit (default 15,000 ms): the child's stdin is closed at
//                                   spawn, and a child still running after ms is killed (SIGKILL);
//                                   once it has exited the run rejects with an Error carrying the
//                                   normalised stdout and stderr and exit { code, signal }
//                      Returns { code, stdout, stderr, requests, files, raw }: every field normalised
//                      (below); raw holds the unnormalised stdout, stderr and requests.
//
// Normalisation, before any compare: the temp checkout path (native, forward-slash and file: URL
// forms) -> <CHECKOUT>; the mock's port -> <PORT>; ISO timestamps in request paths, queries and
// bodies (also percent-encoded) -> <TS>; a Node crash on stderr keeps its first line (the file
// location, with line and column numbers as <LINE>) and the rest becomes <STACK>. A request is
// { method, path, query, headers, body }: the query string split on "&" and sorted by key with
// values kept as sent; every header name and value in the order received, authorization as
// <TOKEN>; the raw body string. `files` maps every name under .zenith/ (sorted, "/"-separated)
// to the SHA-256 of its content after the same <CHECKOUT>, <PORT> and <TS> substitution (the
// CLI's run.json stamps the wall clock), or to "dir" for a directory.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, copyFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const TOKEN = "syn-grader-token-cx";
export const RUN_ID = "syn-run-0001";
export const MODEL = "syn-model";

export const RUBRIC = Object.freeze({
  "rubric/core.md": "# Synthetic core rubric\n\nA synthetic rubric for CLI tests.\n",
  "rubric/peers.md": "# Synthetic peers\n\n- Synthetic Aero: a synthetic peer.\n",
  "rubric/companies/TST.md": "---\nbase_usd: 100000000\ntiny_usd: 100000\nthesis_drivers: [a]\nopen_items: []\nterms: [Synthco]\n---\n# TST\n\nA synthetic sheet.\n",
  "rubric/companies/TS-2.md": "---\nbase_usd: 50000000\ntiny_usd: 50000\nthesis_drivers: [b]\nopen_items: []\nterms: [Synthtwo]\n---\n# TS2\n\nA second synthetic sheet.\n",
  "worker/src/covered.json": JSON.stringify({ tickers: ["TST", "TS2"] }),
});

const TS_RE = /\d{4}-\d{2}-\d{2}T\d{2}(?::|%3A)\d{2}(?::|%3A)\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}(?::|%3A)\d{2})/gi;
const FP_RE = /"(steps|cli)":"[0-9a-f]{16}"/g;
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export async function cliHarness() {
  const requests = [];
  let routes = {};
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = new URL(req.url, "http://mock");
    const rec = { method: req.method, url: req.url, path: url.pathname, rawHeaders: [...req.rawHeaders], body: Buffer.concat(chunks).toString("utf8") };
    requests.push(rec);
    const route = routes[`${req.method} ${url.pathname}`];
    const out = typeof route === "function" ? route(rec) : route || { status: 404, json: { error: "not found" } };
    res.writeHead(out.status || 200, { "content-type": "application/json" });
    res.end(out.text != null ? out.text : JSON.stringify(out.json));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  const api = `http://127.0.0.1:${port}`;
  const dirs = [];

  function checkout({ extra = [] } = {}) {
    const root = mkdtempSync(join(tmpdir(), "zenith-cli-"));
    dirs.push(root);
    const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
    for (const rel of ["grader/zenith.mjs", "grader/aux-lines.mjs", "scripts/rubric-hash.mjs", "worker/src/rubric-text.js", "worker/src/ticker.js", ...extra]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      copyFileSync(join(REPO, rel), join(root, rel));
    }
    for (const [rel, text] of Object.entries(RUBRIC)) put(rel, text);
    return { root };
  }

  // Every spelling of the checkout path a CLI line can hold, longest first.
  function pathForms(root) {
    const forms = new Set([root, root.replace(/\\/g, "/"), pathToFileURL(root).href, decodeURI(pathToFileURL(root).href)]);
    return [...forms].sort((a, b) => b.length - a.length);
  }
  function plain(text, root) {
    let s = String(text);
    for (const f of pathForms(root)) s = s.split(f).join("<CHECKOUT>");
    return s.split(`127.0.0.1:${port}`).join("127.0.0.1:<PORT>").split(`localhost:${port}`).join("localhost:<PORT>");
  }
  const stamped = (text, root) => plain(text, root).replace(TS_RE, "<TS>");

  function normStderr(text, root) {
    const s = plain(text, root);
    if (!s) return "";
    const lines = s.split(/\r?\n/);
    const first = lines[0].replace(/(\.m?js):\d+(?::\d+)?/g, "$1:<LINE>");
    return lines.slice(1).some((l) => l.trim()) ? `${first}\n<STACK>` : first;
  }

  function normRequest(r, root) {
    const q = r.url.indexOf("?");
    let query = null;
    if (q >= 0) {
      const parts = r.url.slice(q + 1).split("&");
      const key = (p) => p.split("=")[0];
      query = parts.map((p, i) => [p, i]).sort((a, b) => (key(a[0]) < key(b[0]) ? -1 : key(a[0]) > key(b[0]) ? 1 : a[1] - b[1]))
        .map(([p]) => p).join("&");
      query = stamped(query, root);
    }
    const headers = [];
    for (let i = 0; i < r.rawHeaders.length; i += 2) {
      const name = r.rawHeaders[i].toLowerCase();
      headers.push([name, name === "authorization" ? "<TOKEN>" : plain(r.rawHeaders[i + 1], root)]);
    }
    // The fingerprint parts a replay submit sends (evaluation redesign step 3) are hashes of this checkout's
    // GRADER.md steps and CLI source: written <HEX16>, so a later CLI edit does not change a recorded body.
    return { method: r.method, path: stamped(r.path, root), query, headers, body: r.body ? stamped(r.body, root).replace(FP_RE, '"$1":"<HEX16>"') : null };
  }

  function zenithFiles(root) {
    const base = join(root, ".zenith");
    const out = {};
    const walk = (rel) => {
      for (const name of readdirSync(join(base, rel)).sort()) {
        const p = rel ? `${rel}/${name}` : name;
        if (statSync(join(base, p)).isDirectory()) { out[p] = "dir"; walk(p); }
        else out[p] = sha256(stamped(readFileSync(join(base, p), "utf8"), root));
      }
    };
    if (existsSync(base)) walk("");
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }

  function runCli(args, { checkout: co, routes: r = {}, files = {}, env: extraEnv = {}, ms = 15000 } = {}) {
    if (!co) throw new Error("runCli needs a checkout");
    routes = r;
    for (const [rel, v] of Object.entries(files)) {
      mkdirSync(dirname(join(co.root, rel)), { recursive: true });
      writeFileSync(join(co.root, rel), typeof v === "string" ? v : JSON.stringify(v, null, 1));
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ZENITH_/i.test(k) && k !== "NODE_OPTIONS"));
    Object.assign(env, { ZENITH_API: api, ZENITH_GRADER_TOKEN: TOKEN, ZENITH_RUN_ID: RUN_ID, ZENITH_MODEL: MODEL });
    for (const [k, v] of Object.entries(extraEnv)) { if (v == null) delete env[k]; else env[k] = v; }
    const from = requests.length;
    return new Promise((resolve, reject) => {
      // stdin is closed from the start; a run longer than `ms` is killed and fails with its output so
      // far, but only once the child has exited (until then it still holds the checkout as its cwd).
      const p = spawn(process.execPath, [join(co.root, "grader", "zenith.mjs"), ...args], { cwd: co.root, env, stdio: ["ignore", "pipe", "pipe"] });
      const out = [], err = [];
      let killed = null;
      const timer = setTimeout(() => {
        killed = new Error(`the CLI did not exit within ${ms} ms`);
        killed.stdout = plain(Buffer.concat(out).toString("utf8"), co.root);
        killed.stderr = normStderr(Buffer.concat(err).toString("utf8"), co.root);
        p.kill("SIGKILL");
      }, ms);
      p.stdout.on("data", (d) => out.push(d));
      p.stderr.on("data", (d) => err.push(d));
      p.on("error", (e) => { clearTimeout(timer); reject(e); });
      p.on("close", (code, signal) => {
        clearTimeout(timer);
        if (killed) { killed.exit = { code, signal }; return reject(killed); }
        const stdout = Buffer.concat(out).toString("utf8");
        const stderr = Buffer.concat(err).toString("utf8");
        if (stdout.includes(TOKEN) || stderr.includes(TOKEN)) return reject(new Error("the CLI printed the grader token"));
        const sent = requests.slice(from);
        resolve({
          code,
          stdout: plain(stdout, co.root),
          stderr: normStderr(stderr, co.root),
          requests: sent.map((x) => normRequest(x, co.root)),
          files: zenithFiles(co.root),
          raw: { stdout, stderr, requests: sent },
        });
      });
    });
  }

  async function close() {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return { api, port, checkout, runCli, close };
}

// JSON text for a fixture: format characters, line and paragraph separators and C1 controls are
// written as \u escapes, so the file stays readable and holds no invisible character.
const HIDDEN = new RegExp(`[\\p{Cf}\\x80-\\x9f${String.fromCharCode(0x2028, 0x2029)}]`, "gu");
export function fixtureJson(value) {
  return JSON.stringify(value, null, 1).replace(HIDDEN,
    (ch) => [...Array(ch.length).keys()].map((i) => `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`).join("")) + "\n";
}
