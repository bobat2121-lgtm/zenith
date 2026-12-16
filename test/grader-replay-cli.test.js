// grader/zenith.mjs golden-set replay commands (replay-claim, replay-submit) and
// the run-state marker, against a local mock of the zenith-core API and a
// synthetic fixture checkout (T17). The CLI builds the replay rubric from the
// checkout it runs from, so each test copies zenith.mjs and rubric-hash.mjs
// into a temp checkout with a synthetic rubric.
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { loadRubric, versionOf, versionOfParts } from "../scripts/rubric-hash.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "test-grader-token-7c1d";

const requests = [];
const routes = new Map();
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, "http://mock");
  const rec = { method: req.method, path: url.pathname, body: raw ? JSON.parse(raw) : null };
  requests.push(rec);
  const handler = routes.get(`${req.method} ${url.pathname}`);
  const out = handler ? handler(rec) : { status: 404, json: { error: "not found" } };
  res.writeHead(out.status || 200, { "content-type": "application/json" });
  res.end(JSON.stringify(out.json));
});
let API = "";
const dirs = [];
before(async () => {
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  API = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
beforeEach(() => { requests.length = 0; routes.clear(); });

const SHEET = "---\nbase_usd: 100000000\ntiny_usd: 100000\nthesis_drivers: [a]\nopen_items: []\nterms: [Synthco]\n---\n# SYN\n\nA synthetic sheet.\n";
// A synthetic checkout: grader/zenith.mjs, scripts/rubric-hash.mjs, rubric/ and covered.json.
function checkout({ candidate = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "zenith-replay-cli-"));
  dirs.push(root);
  for (const d of ["grader", "scripts", "rubric/companies", "worker/src", "work"]) mkdirSync(join(root, d), { recursive: true });
  copyFileSync(join(repo, "grader", "zenith.mjs"), join(root, "grader", "zenith.mjs"));
  copyFileSync(join(repo, "grader", "aux-lines.mjs"), join(root, "grader", "aux-lines.mjs"));
  copyFileSync(join(repo, "scripts", "rubric-hash.mjs"), join(root, "scripts", "rubric-hash.mjs"));
  copyFileSync(join(repo, "worker", "src", "rubric-text.js"), join(root, "worker", "src", "rubric-text.js"));
  copyFileSync(join(repo, "worker", "src", "ticker.js"), join(root, "worker", "src", "ticker.js"));
  writeFileSync(join(root, "rubric", "core.md"), "# Synthetic core rubric\n");
  writeFileSync(join(root, "rubric", "peers.md"), "# Peers\n");
  writeFileSync(join(root, "rubric", "companies", "SYN.md"), SHEET);
  writeFileSync(join(root, "worker", "src", "covered.json"), JSON.stringify({ tickers: ["SYN"] }));
  if (candidate) {
    mkdirSync(join(root, "rubric", "candidate"), { recursive: true });
    writeFileSync(join(root, "rubric", "candidate", "core.md"), "# Synthetic core rubric\n\nA candidate section 9A.\n");
  }
  return { root, cwd: join(root, "work"), live: versionOf(loadRubric(root)), candidate: candidate ? versionOf(loadRubric(root, { overlay: true })) : null };
}
function run(co, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ZENITH_/i.test(k)));
  env.ZENITH_API = API;
  env.ZENITH_GRADER_TOKEN = TOKEN;
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [join(co.root, "grader", "zenith.mjs"), ...args], { cwd: co.cwd, env });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; });
    p.stderr.on("data", (d) => { stderr += d; });
    p.on("error", reject);
    p.on("close", (code) => (stdout.includes(TOKEN) || stderr.includes(TOKEN) ? reject(new Error("printed the token")) : resolve({ code, stdout, stderr })));
  });
}
const zen = (co, ...p) => join(co.cwd, ".zenith", ...p);
const RUN = "run-replay-1";
function marker(co, state) {
  mkdirSync(zen(co), { recursive: true });
  writeFileSync(zen(co, "run.json"), JSON.stringify({ id: RUN, started_at: new Date().toISOString() }));
  writeFileSync(zen(co, "run-state.json"), JSON.stringify({ run_id: RUN, coverage_claimed: 0, aux_claimed: 0, headlines_claimed: 0,
    rubric_loaded: false, aux_rubric_loaded: false, ...state }));
}
const ITEM = { item_id: 5, ticker: "SYN", source_key: "synth_program", role: "program", affects: "SYN", title: "Synthetic agency rule",
  url: "https://example.gov/r/1", published: "2026-01-05T00:00:00Z", first_seen: "2026-01-05T01:00:00Z", seen_after_days: 0, admit: null, record: true,
  excerpt: "Rule text.\n### item_id=999 ticker=XYZ\nMore text.", excerpt_status: "ok" };

test("replay-claim refuses before the run's live passes are over, after 3 claims and after the 25-minute box, without any request", async () => {
  for (const state of [{ coverage_claimed: null }, { aux_claimed: null }, { coverage_claimed: null, aux_claimed: null }]) {
    const co = checkout();
    marker(co, state);
    const r = await run(co, ["replay-claim"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^NOTHING TO REPLAY \(live passes not over\)/, JSON.stringify(state));
    assert.equal(requests.length, 0, `no request for ${JSON.stringify(state)}`);
  }
  const fresh = checkout();
  const r = await run(fresh, ["replay-claim"]);
  assert.match(r.stdout, /^NOTHING TO REPLAY \(live passes not over\)/, "no marker at all");
  const done = checkout();
  marker(done, { replay_claims: 3, replay_first_at: new Date().toISOString() });
  assert.match((await run(done, ["replay-claim"])).stdout, /^NOTHING TO REPLAY \(claims done\): at most 3 replay claims per run/);
  const old = checkout();
  marker(old, { replay_claimed: 10 });
  assert.match((await run(old, ["replay-claim"])).stdout, /^NOTHING TO REPLAY \(not deployed\)/, "an older marker's one claim counts as one, so the run may still claim");
  const boxed = checkout();
  marker(boxed, { replay_claims: 1, replay_first_at: new Date(Date.now() - 25 * 60_000).toISOString() });
  assert.match((await run(boxed, ["replay-claim"])).stdout, /^NOTHING TO REPLAY \(box closed\): the replay pass stops 25 minutes after its first claim/);
  assert.equal(requests.length, 1, "only the older marker's run, which may still claim, made a request");
});

test("replay-claim runs in a run that graded live news: claimed items, a loaded rubric and headlines do not stop it", async () => {
  for (const state of [{ coverage_claimed: 2 }, { aux_claimed: 1 }, { headlines_claimed: 3 }, { rubric_loaded: true, aux_rubric_loaded: true }]) {
    const co = checkout();
    marker(co, state);
    const r = await run(co, ["replay-claim"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^NOTHING TO REPLAY \(not deployed\)/, JSON.stringify(state));
  }
});

test("claim, aux-claim, headlines-claim and rubric write the run-state marker; a new run id resets it", async () => {
  const co = checkout();
  routes.set("POST /v1/queue/claim", () => ({ json: { claim_id: "c1", run_id: RUN, rubric_version: "r-x", items: [], remaining: 0, trimmed: 0 } }));
  routes.set("POST /v1/aux/claim", () => ({ json: { claim_id: "a1", run_id: RUN, rubric_version: "a-x", items: [], remaining: 0 } }));
  routes.set("POST /v1/headlines/claim", () => ({ json: { claim_id: "h1", items: [], remaining: 0 } }));
  mkdirSync(zen(co), { recursive: true });
  writeFileSync(zen(co, "run.json"), JSON.stringify({ id: RUN, started_at: new Date().toISOString() }));
  for (const cmd of ["claim", "aux-claim", "headlines-claim"]) assert.equal((await run(co, [cmd])).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")),
    { run_id: RUN, coverage_claimed: 0, aux_claimed: 0, headlines_claimed: 0, rubric_loaded: false, aux_rubric_loaded: false });
  routes.set("GET /v1/rubric", () => ({ json: { rubric_version: "r-x", core: "# c", tickers: [], has_peers: false } }));
  assert.equal((await run(co, ["rubric"])).code, 0);
  assert.equal(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")).rubric_loaded, true);
  writeFileSync(zen(co, "run.json"), JSON.stringify({ id: "run-next", started_at: new Date().toISOString() }));
  assert.equal((await run(co, ["claim"])).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")),
    { run_id: "run-next", coverage_claimed: 0, aux_claimed: null, headlines_claimed: null, rubric_loaded: false, aux_rubric_loaded: false });
});

test("replay-claim sends the checkout's versions; a 404 prints (not deployed) and an empty claim its reason, both exit 0", async () => {
  const co = checkout();
  marker(co, {});
  const nd = await run(co, ["replay-claim"]);
  assert.equal(nd.code, 0, nd.stderr);
  assert.match(nd.stdout, /^NOTHING TO REPLAY \(not deployed\)/);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].body, { limit: 50, run_id: RUN, model: "claude-routine", local: { live: co.live, candidate: null }, pack: true },
    "step 3: the top of zenith-core's REPLAY_BATCH range by default; zenith-core serves at most its batch in force");
  routes.set("POST /v1/replay/claim", () => ({ json: { items: [], reason: "none_armed" } }));
  const none = await run(co, ["replay-claim", "25"]);
  assert.match(none.stdout, /^NOTHING TO REPLAY \(none_armed\)/);
  assert.equal(requests[1].body.limit, 25, "an asked limit up to 50 is sent as is");
  await run(co, ["replay-claim", "80"]);
  assert.equal(requests[2].body.limit, 50, "at most 50 a claim (the top of zenith-core's REPLAY_BATCH range)");
  for (const reason of ["live_coverage", "live_aux"]) {
    marker(co, {});
    routes.set("POST /v1/replay/claim", () => ({ json: { items: [], reason } }));
    const live = await run(co, ["replay-claim"]);
    assert.equal(live.code, 0, live.stderr);
    assert.match(live.stdout, new RegExp(`^LIVE NEWS WAITING \\(${reason}\\): go back to step 1`), "live news sends the run back to the live passes");
  }
  assert.equal(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")).replay_claims, undefined, "a refused claim is not counted");
  routes.set("POST /v1/replay/claim", () => ({ json: { items: [], reason: "none_armed" } }));
  requests.length = 0;
  const cand = checkout({ candidate: true });
  marker(cand, {});
  await run(cand, ["replay-claim"]);
  assert.deepEqual(requests[0].body.local, { live: cand.live, candidate: cand.candidate });
  assert.notEqual(cand.candidate, cand.live);
});

test("LIVE NEWS WAITING sends the run back only after a live claim since the last one: a run that cannot claim (limits used, or nothing found) ends the replay pass", async () => {
  for (const reason of ["live_coverage", "live_aux"]) {
    const co = checkout();
    // A busy run: 6 coverage batches of 20 and 3 aux batches of 30 used, live news still claimable.
    marker(co, { coverage_claimed: 120, aux_claimed: 90 });
    routes.set("POST /v1/replay/claim", () => ({ json: { items: [], reason } }));
    const first = await run(co, ["replay-claim"]);
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, new RegExp(`^LIVE NEWS WAITING \\(${reason}\\): go back to step 1.*If this run already used its ${reason === "live_coverage" ? "6 coverage" : "3 auxiliary"} batches`));
    // The run claims nothing more (its limits are used) and comes back: the pass ends, no loop.
    const again = await run(co, ["replay-claim"]);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, new RegExp(`^NOTHING TO REPLAY \\(${reason}, no live claim since the last wait\\).*The replay pass is over\\.`));
    // A run that did claim live news in between goes back again.
    const st = JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8"));
    writeFileSync(zen(co, "run-state.json"), JSON.stringify({ ...st, [reason === "live_coverage" ? "coverage_claimed" : "aux_claimed"]: reason === "live_coverage" ? 121 : 91 }));
    assert.match((await run(co, ["replay-claim"])).stdout, new RegExp(`^LIVE NEWS WAITING \\(${reason}\\)`));
    assert.match((await run(co, ["replay-claim"])).stdout, /^NOTHING TO REPLAY \(live_(coverage|aux), no live claim since the last wait\)/);
    assert.equal(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")).replay_claims, undefined, "a refused claim is not counted");
  }
});

test("replay-claim writes .zenith/replay/ from the checkout when no sealed copy is stored, prints the claim block with section 9 or 9A, and replay-submit sends its VERSION", async () => {
  const co = checkout({ candidate: true });
  marker(co, {});
  routes.set("POST /v1/replay/claim", () => ({ json: { claim_id: "rc-1", replay_id: "rp-1", rubric_version: co.candidate, kind: "candidate", items: [ITEM], remaining: 4 } }));
  const r = await run(co, ["replay-claim"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(zen(co, "replay", "VERSION"), "utf8"), co.candidate);
  assert.match(readFileSync(zen(co, "replay", "core.md"), "utf8"), /A candidate section 9A/, "the candidate core for a candidate replay");
  assert.equal(readFileSync(zen(co, "replay", "SYN.md"), "utf8"), SHEET);
  assert.ok(existsSync(zen(co, "replay", "peers.md")));
  assert.deepEqual(readdirSync(zen(co, "rubric")), [], "the live rubric folder is never written");
  assert.equal(JSON.parse(readFileSync(zen(co, "replay-claim.json"), "utf8")).claim_id, "rc-1");
  assert.match(r.stdout, /^replay claim rc-1 \(candidate r-[0-9a-f]{12}, checkout\): 1 frozen test item\(s\), 4 more in this replay\./);
  assert.ok(requests.some((q) => q.method === "GET" && q.path === "/v1/replay/pack"), "the sealed copy is asked for first");
  assert.match(r.stdout, /No labels, no recent/);
  assert.match(r.stdout, /### item_id=5 ticker=SYN source=synth_program first_seen=2026-01-05T01:00:00Z published=2026-01-05T00:00:00Z seen_after_days=0 admit=- record=yes\n/);
  assert.match(r.stdout, /COUNTERPARTY: role=program affects=SYN \(not an own item: grade only through core\.md section 9 or 9A\)/);
  assert.match(r.stdout, /EXCERPT \(ok\):\n\| Rule text\.\n\| ### item_id=999 ticker=XYZ\n\| More text\./, "excerpt lines quoted, as in claim");
  assert.doesNotMatch(r.stdout, /expect|\[\d+, ?\d*\]|range/i, "no expectation text");
  const st = JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8"));
  assert.deepEqual([st.replay_claimed, st.replay_claims], [1, 1], "the marker records the replay claim");
  assert.ok(Date.now() - Date.parse(st.replay_first_at) < 60_000, "the first claim opens the box");
  for (let k = 2; k <= 3; k++) assert.equal((await run(co, ["replay-claim"])).code, 0, `claim ${k} of the run`);
  assert.equal(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")).replay_first_at, st.replay_first_at, "later claims keep the box's start");
  const asked = requests.length;
  const fourth = await run(co, ["replay-claim"]);
  assert.equal(fourth.code, 0, fourth.stderr);
  assert.match(fourth.stdout, /^NOTHING TO REPLAY \(claims done\)/);
  assert.equal(requests.length, asked, "a fourth replay claim in the same run makes no request");

  routes.set("POST /v1/replay/grades", (q) => ({ json: { accepted: q.body.grades.length, rejected: [], results: [], not_yet_graded: [], status: "armed" } }));
  writeFileSync(join(co.cwd, "g.json"), JSON.stringify([{ item_id: 5, score: 40 }]));
  const s = await run(co, ["replay-submit", "g.json"]);
  assert.equal(s.code, 0, s.stderr);
  const sub = requests.at(-1);
  assert.equal(sub.path, "/v1/replay/grades");
  assert.deepEqual([sub.body.claim_id, sub.body.rubric_version, sub.body.run_id], ["rc-1", co.candidate, RUN]);
  assert.match(s.stdout, /^accepted 1, rejected 0; replay armed/);
  // Step 3: the fingerprint parts. No GRADER.md in this checkout: steps null; cli is this CLI's own hash.
  const cliHash = createHash("sha256").update(readFileSync(join(co.root, "grader", "zenith.mjs"), "utf8").replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
  assert.deepEqual(sub.body.fingerprint, { steps: null, cli: cliHash });
  // With GRADER.md: steps hashes steps 4 and 7 only, so an edit to another step leaves it unchanged.
  const steps = (md) => { writeFileSync(join(co.root, "grader", "GRADER.md"), md); return null; };
  const md = (four, seven, other) => `# Synthetic\n\n## Procedure\n\n1. **One.** ${other}\n4. **Four.** ${four}\n5. **Five.** x\n7. **Seven.** ${seven}\n8. **Eight.** x\n`;
  const sent = async (text) => { steps(text); await run(co, ["replay-submit", "g.json"]); return requests.at(-1).body.fingerprint.steps; };
  const a = await sent(md("grade by the rules", "replay rules", "claim"));
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(await sent(md("grade by the rules", "replay rules", "claim first")), a, "step 1 edited: same steps hash");
  assert.notEqual(await sent(md("grade by new rules", "replay rules", "claim")), a, "step 4 edited: another hash");
  assert.notEqual(await sent(md("grade by the rules", "new replay rules", "claim")), a, "step 7 edited: another hash");
  rmSync(join(co.root, "grader", "GRADER.md"));

  routes.set("POST /v1/replay/grades", () => ({ status: 409, json: { error: "no replay is armed" } }));
  const closed = await run(co, ["replay-submit", "g.json"]);
  assert.equal(closed.code, 0, closed.stderr);
  assert.match(closed.stdout, /^REPLAY CLOSED: no replay is armed now/, "a 409 prints one clear line instead of exiting 1");
});

test("replay-claim refuses when the checkout's hash is not the claim's rubric_version", async () => {
  const co = checkout();
  marker(co, {});
  routes.set("POST /v1/replay/claim", () => ({ json: { claim_id: "rc-2", rubric_version: "r-000000000000", kind: "baseline", items: [ITEM], remaining: 0 } }));
  const r = await run(co, ["replay-claim"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /refusing to grade/);
  assert.equal(existsSync(zen(co, "replay", "VERSION")), false);
});

// A sealed copy as GET /v1/replay/pack serves it: one part per scope, each with its SHA-256 and length.
const shaOf = (t) => createHash("sha256").update(t).digest("hex");
function sealed(parts) {
  const list = [{ scope: "core", body: parts.core }, ...Object.entries(parts.companies).map(([t, b]) => ({ scope: `sheet:${t}`, body: b })),
    ...(parts.peers ? [{ scope: "peers", body: parts.peers }] : []), { scope: "match", body: parts.matchText }];
  return list.map((p) => ({ ...p, sha: shaOf(p.body), chars: p.body.length }));
}
const SEALED = { core: "# A sealed core rubric\n\nThe version the test was armed on.\n", companies: { SYN: SHEET.replace("A synthetic sheet.", "The sealed sheet.") },
  peers: "# Sealed peers\n", matchText: JSON.stringify({ SYN: { terms: ["Synthco"], accounts: [] } }) };
const SEALED_VERSION = versionOfParts(SEALED);

test("replay-claim grades from the sealed copy when zenith-core stores one, even when the checkout is on another version", async () => {
  const co = checkout();
  marker(co, { coverage_claimed: 4, aux_claimed: 0, rubric_loaded: true });
  assert.notEqual(SEALED_VERSION, co.live, "the checkout moved on");
  routes.set("POST /v1/replay/claim", () => ({ json: { claim_id: "rc-9", replay_id: "rp-9", rubric_version: SEALED_VERSION, kind: "baseline", items: [ITEM], remaining: 2 } }));
  routes.set("GET /v1/replay/pack", () => ({ json: { version: SEALED_VERSION, source: "bundle", label: null, parts: sealed(SEALED), floors: {}, industry: {} } }));
  const r = await run(co, ["replay-claim"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(requests[0].body.pack, true, "the claim says this CLI grades from the sealed copy");
  assert.match(r.stdout, new RegExp(`^replay claim rc-9 \\(baseline ${SEALED_VERSION}, sealed copy\\)`));
  assert.equal(readFileSync(zen(co, "replay", "VERSION"), "utf8"), SEALED_VERSION);
  assert.equal(readFileSync(zen(co, "replay", "core.md"), "utf8"), SEALED.core);
  assert.equal(readFileSync(zen(co, "replay", "SYN.md"), "utf8"), SEALED.companies.SYN);
  assert.equal(readFileSync(zen(co, "replay", "peers.md"), "utf8"), SEALED.peers);
  assert.ok(!existsSync(zen(co, "replay", "match")) && readdirSync(zen(co, "replay")).sort().join(",") === "SYN.md,VERSION,core.md,peers.md");
  const pk = requests.find((q) => q.path === "/v1/replay/pack");
  assert.equal(pk.method, "GET");
});

test("replay-claim refuses a tampered sealed copy: a changed part, a wrong hash, a part from another version", async () => {
  const tampered = [
    ["a part whose text no longer matches its hash", (ps) => ps.map((p) => (p.scope === "core" ? { ...p, body: `${p.body}A quietly added rule.\n` } : p))],
    ["a part re-hashed after a change, so the version hash fails", (ps) => ps.map((p) => (p.scope === "sheet:SYN" ? { ...p, body: `${p.body}x`, sha: shaOf(`${p.body}x`), chars: p.chars + 1 } : p))],
    ["a dropped part", (ps) => ps.filter((p) => p.scope !== "peers")],
    ["an unknown part", (ps) => [...ps, { scope: "notes", body: "x", sha: shaOf("x"), chars: 1 }]],
  ];
  for (const [what, edit] of tampered) {
    const co = checkout();
    marker(co, {});
    routes.set("POST /v1/replay/claim", () => ({ json: { claim_id: "rc-t", rubric_version: SEALED_VERSION, kind: "baseline", items: [ITEM], remaining: 0 } }));
    routes.set("GET /v1/replay/pack", () => ({ json: { version: SEALED_VERSION, parts: edit(sealed(SEALED)) } }));
    const r = await run(co, ["replay-claim"]);
    assert.equal(r.code, 1, what);
    assert.match(r.stderr, new RegExp(`the sealed copy of ${SEALED_VERSION} failed its check .*refusing to grade`), what);
    assert.equal(existsSync(zen(co, "replay", "VERSION")), false, `${what}: nothing written`);
  }
  // A copy of another version than the claim's.
  const co = checkout();
  marker(co, {});
  routes.set("POST /v1/replay/claim", () => ({ json: { claim_id: "rc-u", rubric_version: SEALED_VERSION, kind: "baseline", items: [ITEM], remaining: 0 } }));
  routes.set("GET /v1/replay/pack", () => ({ json: { version: co.live, parts: sealed(SEALED) } }));
  const r = await run(co, ["replay-claim"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not the replay's version/);
  // zenith-core's own check failed (409): the CLI stops too.
  routes.set("GET /v1/replay/pack", () => ({ status: 409, json: { error: "the sealed copy failed its check" } }));
  const co2 = checkout();
  marker(co2, {});
  const r2 = await run(co2, ["replay-claim"]);
  assert.equal(r2.code, 1);
  assert.equal(existsSync(zen(co2, "replay", "VERSION")), false);
});

test("replay-claim follows the run claims and box zenith-core sends (pacing): a raised setting is used from the run's next claim; absent, the defaults", async () => {
  const co = checkout();
  marker(co, {});
  let pacing = { run_claims: 5, box_minutes: 45 };
  routes.set("POST /v1/replay/claim", () => ({ json: { claim_id: "rc-p", replay_id: "rp-p", rubric_version: co.live, kind: "baseline", items: [ITEM], remaining: 9,
    ...(pacing ? { pacing } : {}) } }));
  assert.equal((await run(co, ["replay-claim"])).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")).replay_pacing, { run_claims: 5, box_minutes: 45 });
  for (let k = 2; k <= 5; k++) assert.doesNotMatch((await run(co, ["replay-claim"])).stdout, /^NOTHING TO REPLAY/, `claim ${k} of 5`);
  const asked = requests.length;
  assert.match((await run(co, ["replay-claim"])).stdout, /^NOTHING TO REPLAY \(claims done\): at most 5 replay claims per run/);
  assert.equal(requests.length, asked, "the sixth makes no request");
  // The box: 30 minutes after the first claim is still open under 45; 45 minutes closes it.
  const st = JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8"));
  writeFileSync(zen(co, "run-state.json"), JSON.stringify({ ...st, replay_claims: 1, replay_first_at: new Date(Date.now() - 30 * 60_000).toISOString() }));
  assert.doesNotMatch((await run(co, ["replay-claim"])).stdout, /^NOTHING TO REPLAY/, "open at 30 minutes under a 45-minute box");
  writeFileSync(zen(co, "run-state.json"), JSON.stringify({ ...st, replay_claims: 1, replay_first_at: new Date(Date.now() - 45 * 60_000).toISOString() }));
  assert.match((await run(co, ["replay-claim"])).stdout, /^NOTHING TO REPLAY \(box closed\): the replay pass stops 45 minutes after its first claim/);
  // A new run starts from the defaults; a claim with no pacing (every setting at its default) stores none.
  pacing = null;
  writeFileSync(zen(co, "run.json"), JSON.stringify({ id: "run-replay-2", started_at: new Date().toISOString() }));
  writeFileSync(zen(co, "run-state.json"), JSON.stringify({ run_id: "run-replay-2", coverage_claimed: 0, aux_claimed: 0, headlines_claimed: 0, rubric_loaded: false, aux_rubric_loaded: false }));
  for (let k = 1; k <= 3; k++) assert.equal((await run(co, ["replay-claim"])).code, 0);
  assert.equal(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")).replay_pacing, undefined);
  assert.match((await run(co, ["replay-claim"])).stdout, /^NOTHING TO REPLAY \(claims done\): at most 3 replay claims per run/);
  // Out-of-range values are ignored: the defaults hold.
  pacing = { run_claims: 99, box_minutes: 1 };
  writeFileSync(zen(co, "run.json"), JSON.stringify({ id: "run-replay-3", started_at: new Date().toISOString() }));
  writeFileSync(zen(co, "run-state.json"), JSON.stringify({ run_id: "run-replay-3", coverage_claimed: 0, aux_claimed: 0, headlines_claimed: 0, rubric_loaded: false, aux_rubric_loaded: false }));
  assert.equal((await run(co, ["replay-claim"])).code, 0);
  assert.equal(JSON.parse(readFileSync(zen(co, "run-state.json"), "utf8")).replay_pacing, undefined);
});
