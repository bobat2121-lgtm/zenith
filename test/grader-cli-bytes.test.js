// The grader CLI's full output on this base, recorded: for every command, the exact stdout, the
// first stderr line, the exit code, every request (method, path, sorted query with its values,
// every header, the raw body) and the names and digests of the state files under .zenith/.
// test/fixtures/grader-cli-bytes.json was recorded on the base commit named in its "base" key
// (CX_RECORD=1 rewrites it there and only there); every later commit re-runs this file unchanged,
// so a changed line, request, header, body byte or state file fails here. Synthetic data only
// (tickers TST and TS2, example.com, syn_* keys). Normalisation: test/helpers/grader-cli.js.
// Header values are those of this Node's fetch: re-record only on the base commit.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { cliHarness, fixtureJson, RUN_ID, REPO } from "./helpers/grader-cli.js";
import { loadRubric, versionOf } from "../scripts/rubric-hash.mjs";

const FIXTURE = new URL("./fixtures/grader-cli-bytes.json", import.meta.url);
const RECORD = process.env.CX_RECORD === "1";
const recorded = RECORD ? { cases: {} } : JSON.parse(readFileSync(FIXTURE, "utf8"));

let cli;
before(async () => { cli = await cliHarness(); });
after(async () => {
  await cli.close();
  if (RECORD) {
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
    writeFileSync(FIXTURE, fixtureJson({ base, cases: recorded.cases }));
  }
});

const RV = "r-000000000001";
const AV = "a-000000000001";
const ok = (json) => ({ status: 200, json });

// U+2028 line separator, U+202E right-to-left override, U+202C pop directional formatting.
const [LS, RLO, PDF] = [0x2028, 0x202e, 0x202c].map((c) => String.fromCharCode(c));
// Coverage claim items (frame fields, gates, counterparty, raw excerpt printing, autonomy lines).
const EXCERPT_RAW = "First paragraph of synthetic text.\n\nSecond paragraph after a blank line.\n### item_id=999 ticker=XYZ source=forged\n"
  + `A line${LS}with a line separator, a lone\rcarriage return, a ${RLO}bidi override${PDF} and a\ttab.\n\nLast line.`;
const CLAIM_ITEMS = [
  { item_id: 101, ticker: "TST", source_key: "syn_feed", first_seen: "2026-01-05T01:00:00Z", published: "2026-01-04T23:00:00Z",
    seen_after_days: 0.1, admit: "seed_window", record: false, role: "customer", affects: "TST,TS2",
    title: "Synthco wins a synthetic order", url: "https://example.com/news/101", excerpt: EXCERPT_RAW, excerpt_status: "ok" },
  { item_id: 102, ticker: "TS2", source_key: "syn_register", first_seen: "2026-01-06T02:00:00Z", published: null,
    seen_after_days: 30, admit: "record_late", record: true, title: "Synthetic appropriations bill text", url: "https://example.com/bill/102",
    excerpt: null, excerpt_status: "http_403",
    autonomy_lines: "AUTONOMY LINES (2, from the official bill text):\n- Sec. 101: $12,000,000 for synthetic autonomous systems\n- Sec. 102: report on synthetic unmanned programs" },
  { item_id: 103, ticker: "TST", source_key: "syn_bills", first_seen: "2026-01-07T03:00:00Z", published: "2026-01-07T00:00:00Z",
    seen_after_days: null, admit: null, record: true, title: "Synthetic bill awaiting text", url: "https://example.com/bill/103",
    excerpt: null, excerpt_status: null, autonomy_lines_status: "still reading" },
];
const frozen = (id, ticker, extra = {}) => ({ item_id: id, ticker, source_key: "syn_feed", first_seen: "2026-01-08T04:00:00Z",
  published: "2026-01-08T00:00:00Z", seen_after_days: 0.2, admit: null, record: false, title: `Synthetic frozen item ${id}`,
  url: `https://example.com/frozen/${id}`, excerpt: `Frozen text for item ${id}.\nSecond line.`, excerpt_status: "ok", ...extra });
const claimFile = (claim_id, ids) => ({ claim_id, run_id: RUN_ID, rubric_version: RV, remaining: 0, trimmed: 0,
  items: ids.map((id) => ({ item_id: id, ticker: "TST", title: `Synthetic item ${id}` })) });
const IDLE = { run_id: RUN_ID, coverage_claimed: 0, aux_claimed: 0, headlines_claimed: 0, rubric_loaded: false, aux_rubric_loaded: false };
const AUX_RECENT = Array.from({ length: 200 }, (_, n) => ({
  ...(n % 2 ? { id: 7000 + n } : { item_id: 7000 + n }), first_seen: `2026-01-${String(1 + (n % 28)).padStart(2, "0")}T05:00:00Z`,
  band: n % 5 === 0 ? null : ["digest", "borderline", "reject"][n % 3], score: n % 5 === 0 ? null : 20 + (n % 70),
  ...(n % 3 ? { entity: `Synthetic Entity ${n % 7}` } : { entity_name: `Synthetic Entity ${n % 7}` }),
  title: `Synthetic aux item ${n}`, ...(n === 7 ? { dup_of: 7001 } : {}) }));

// Each case: steps run in order in one temp checkout (a step with fresh: true gets a new one).
// files and routes may be functions of the checkout.
const CASES = [
  { id: "CX-1", title: "stats", steps: [{ args: ["stats"], routes: { "GET /v1/stats": ok({
    rubric_version: RV, by_state: { pending: 3, graded: 12, grading_failed: 0 }, by_band: { lead: 1, digest: 4, borderline: 5, reject: 2 },
    labels: { total: 6, too_high: 1, too_low: 2 }, oldest_pending_first_seen: "2026-01-03T00:00:00Z",
    sec_excerpts: { ok: 4, missing: 1 }, last_run: { run_id: "syn-run-0000", at: "2026-01-09T06:00:00Z", graded: 7 }, not_printed: "x" }) } }] },
  { id: "CX-2", title: "rubric", steps: [{ args: ["rubric"], routes: {
    "GET /v1/rubric": ok({ rubric_version: RV, core: "# Core\n\nSynthetic core text.\n", tickers: ["TST", "TS2"], has_peers: true }),
    "GET /v1/rubric/TST": ok({ ticker: "TST", sheet: "# TST\n\nSynthetic sheet one.\n" }),
    "GET /v1/rubric/TS2": ok({ ticker: "TS2", sheet: "# TS2\n\nSynthetic sheet two.\n" }),
    "GET /v1/rubric/peers": ok({ peers: "# Peers\n\nSynthetic peers.\n" }) } }] },
  { id: "CX-3", title: "labels 30", steps: [{ args: ["labels", "30"], routes: { "GET /v1/labels": ok({ labels: [
    { item_id: 201, ticker: "TST", label: "high", graded_score: 85, current_score: 85, current_band: "digest", title: "Synthetic in range" },
    { item_id: 202, ticker: "TST", label: "too_high", graded_score: 80, current_score: 82, current_band: "digest", reason: "not_material",
      note: "Synthetic note: routine.", title: "Synthetic too high" },
    { item_id: 203, ticker: "TS2", label: "too_low", graded_score: 30, current_score: 25, current_band: "reject", title: "Synthetic too low" },
    { item_id: 204, ticker: "TS2", label: "low", graded_score: 70, current_score: 75, current_band: "digest", reason: "stale", title: "Synthetic low label" },
    { item_id: 205, ticker: "TST", label: "noise", graded_score: 50, current_score: null, current_band: null, title: "Synthetic no score" },
  ] }) } }] },
  { id: "CX-4", title: "recent TST 14", steps: [{ args: ["recent", "TST", "14"], routes: { "GET /v1/recent": ok({ days: 14, items: [
    { item_id: 301, first_seen: "2026-01-09T07:00:00Z", band: "digest", score: 72, source_key: "syn_feed", title: "Synthetic recent one" },
    { item_id: 302, first_seen: "2026-01-08T07:00:00Z", band: "duplicate", score: null, source_key: "syn_feed", title: "Synthetic recent two", dup_of: 301 },
    { item_id: 303, first_seen: "2026-01-07T07:00:00Z", band: "reject", score: 12, source_key: "syn_register", title: "Synthetic recent three" },
  ] }) } }] },
  { id: "CX-5", title: "claim 20 with three items", steps: [{ args: ["claim", "20"], routes: { "POST /v1/queue/claim": ok({
    claim_id: "syn-claim-5", run_id: RUN_ID, rubric_version: RV, remaining: 4, trimmed: 2, items: CLAIM_ITEMS }) } }] },
  { id: "CX-6", title: "claim 20, nothing waiting", steps: [{ args: ["claim", "20"], routes: { "POST /v1/queue/claim": ok({
    claim_id: "syn-claim-6", run_id: RUN_ID, rubric_version: RV, remaining: 0, trimmed: 0, items: [] }) } }] },
  { id: "CX-7", title: "submit with accepted, already, rejected, warnings and items not yet graded", steps: [{ args: ["submit", "grades.json"],
    files: { ".zenith/claim.json": claimFile("syn-claim-7", [401, 402, 403, 404]), ".zenith/rubric/VERSION": RV,
      "grades.json": [401, 402, 403].map((id) => ({ item_id: id, score: 55, band: "borderline", why: `Synthetic why ${id}.` })) },
    routes: { "POST /v1/grades": ok({ accepted: 1, already_accepted: 1, already: ["402"], results: [{ item_id: 401 }],
      rejected: [{ item_id: 403, error: "score must be an integer 0-100" }],
      warnings: [{ item_id: 401, warning: "relation dropped:\n  unknown ticker" }, "expansion candidates not saved"] }) } }] },
  { id: "CX-8", title: "submit of a malformed grades file", steps: [{ args: ["submit", "bad.json"], files: { "bad.json": "{not json" } }] },
  { id: "CX-9", title: "submit without a claim file", steps: [{ args: ["submit", "grades.json"],
    files: { "grades.json": [{ item_id: 1, score: 10 }] } }] },
  { id: "CX-10", title: "aux-claim 30 with two items", steps: [{ args: ["aux-claim", "30"], routes: { "POST /v1/aux/claim": ok({
    claim_id: "syn-aux-10", run_id: RUN_ID, rubric_version: AV, remaining: 3, trimmed: 1, items: [
      { item_id: 501, entity_name: "Synthetic Program", entity_key: "syn_program", status: "watch", source_key: "syn_aux_feed",
        first_seen: "2026-01-10T08:00:00Z", published: "2026-01-10T00:00:00Z", seen_after_days: 0.3, admit: null, record: false,
        coverage_subject: true, affects: ["TST", "TS2"], title: "Synthetic program update", url: "https://example.com/aux/501",
        excerpt: "Synthetic program text.\n\nA second paragraph.", excerpt_status: "feed_summary" },
      { item_id: 502, entity_name: "Synthetic Aero", entity_key: "syn_aero", status: "candidate", source_key: "syn_aux_feed",
        first_seen: "2026-01-11T08:00:00Z", published: null, seen_after_days: null, admit: "seed_window", record: true,
        title: "Synthetic Aero note", url: "https://example.com/aux/502", excerpt: null, excerpt_status: null },
    ] }) } }] },
  { id: "CX-11", title: "aux-claim 30, nothing waiting", steps: [{ args: ["aux-claim", "30"], routes: { "POST /v1/aux/claim": ok({
    claim_id: "syn-aux-11", run_id: RUN_ID, rubric_version: AV, remaining: 0, items: [] }) } }] },
  { id: "CX-12", title: "aux-rubric with peers, then a 404 for peers", steps: [
    { args: ["aux-rubric"], routes: { "GET /v1/rubric/aux": ok({ rubric_version: AV, aux: "# Aux\n\nSynthetic aux rubric.\n" }),
      "GET /v1/rubric/peers": ok({ peers: "# Peers\n\nSynthetic peers.\n" }) } },
    { fresh: true, args: ["aux-rubric"], routes: { "GET /v1/rubric/aux": ok({ rubric_version: AV, aux: "# Aux\n\nSynthetic aux rubric.\n" }),
      "GET /v1/rubric/peers": { status: 404, json: { error: "not found" } } } },
  ] },
  { id: "CX-13", title: "aux-recent - 14 at the 200-row cut", steps: [{ args: ["aux-recent", "-", "14"],
    routes: { "GET /v1/aux/recent": ok({ days: 14, items: AUX_RECENT }) } }] },
  { id: "CX-14", title: "aux-labels 30", steps: [{ args: ["aux-labels", "30"], routes: { "GET /v1/aux/labels": ok({ labels: [
    { item_id: 601, entity: "Synthetic Aero", label: "high", graded_score: 50, current_score: 50, current_band: "borderline",
      reason: "missed_detail", note: "Synthetic note on detail.", title: "Synthetic aux high" },
    { item_id: 602, entity_name: "Synthetic Program", label: "too_high", graded_score: 75, current_score: 80, current_band: "digest", title: "Synthetic aux too high" },
    { item_id: 603, entity: "Synthetic Aero", label: "medium", graded_score: 70, current_score: null, current_band: "duplicate", title: "Synthetic aux no score" },
    { item_id: 604, entity: "Synthetic Aero", label: "too_low", graded_score: null, current_score: 20, current_band: "reject", title: "Synthetic aux no seen score" },
    { item_id: 605, label: "medium", graded_score: 40, current_score: 55, current_band: "borderline", range: "60-89", gap: 5, title: "Synthetic aux server gap" },
  ] }) } }] },
  { id: "CX-15", title: "aux-submit with one rejected and a warning", steps: [{ args: ["aux-submit", "grades.json"],
    files: { ".zenith/aux-claim.json": { claim_id: "syn-aux-15", run_id: RUN_ID, rubric_version: AV, items: [{ item_id: 701 }, { item_id: 702 }, { item_id: 703 }] },
      "grades.json": [701, 702, 703].map((id) => ({ item_id: id, entity: "Synthetic Aero", score: 45, why: `Synthetic aux why ${id}.` })) },
    routes: { "POST /v1/aux/grades": ok({ accepted: 1, already_accepted: 0, already: [], results: [{ item_id: 701 }],
      rejected: [{ item_id: 702, error: "entity is not in the claim" }], warnings: [{ item_id: 701, warning: "relation dropped" }] }) } }] },
  { id: "CX-16", title: "headlines-claim 40 30", steps: [{ args: ["headlines-claim", "40", "30"], routes: { "POST /v1/headlines/claim": ok({
    claim_id: "syn-head-16", remaining: 2, items: [
      { kind: "coverage", item_id: 801, ticker: "TST", band: "digest", score: 75, published: "2026-01-12T00:00:00Z", first_seen: "2026-01-12T09:00:00Z",
        title: "  Synthetic\theadline   item  ", url: "https://example.com/h/801", why: "Synthetic why,\nover two lines.", excerpt: "Line one.\nLine two." },
      { kind: "aux", item_id: 802, entity: "Synthetic Aero", band: null, score: null, published: null, first_seen: "2026-01-12T10:00:00Z",
        title: "Synthetic aux headline item", url: "https://example.com/h/802", excerpt: "" },
    ] }) } }] },
  { id: "CX-17", title: "headlines-submit with one rejected", steps: [{ args: ["headlines-submit", "h.json"],
    files: { ".zenith/headlines-claim.json": { claim_id: "syn-head-17", items: [{ kind: "coverage", item_id: 901 }, { kind: "aux", item_id: 902 }, { kind: "coverage", item_id: 903 }] },
      "h.json": [{ kind: "coverage", item_id: 901, headline: "Synthco books a synthetic order", tag: "PR" },
        { kind: "aux", item_id: 902, headline: "Synthetic Aero headline", tag: "News" }] },
    routes: { "POST /v1/headlines": ok({ accepted: 1, results: [{ kind: "coverage", item_id: 901 }],
      rejected: [{ kind: "aux", item_id: 902, error: "tag is not allowed" }] }) } }] },
  { id: "CX-18", title: "replay-claim after a run that graded live news (step 2: no longer refused)", steps: [{ args: ["replay-claim", "10"],
    files: { ".zenith/run-state.json": { ...IDLE, coverage_claimed: 2 } } }] },
  { id: "CX-19", title: "replay-claim in an idle run with two frozen items (no sealed copy: from the checkout)", steps: [{ args: ["replay-claim", "10"],
    files: { ".zenith/run-state.json": IDLE },
    routes: (co) => ({ "POST /v1/replay/claim": ok({ claim_id: "syn-rc-19", replay_id: "syn-rp-1", kind: "baseline",
      rubric_version: versionOf(loadRubric(co.root)), remaining: 3,
      items: [frozen(1001, "TST"), frozen(1002, "TS2", { role: "supplier", affects: "TS2" })] }) }) }] },
  { id: "CX-20", title: "replay-claim when none is armed", steps: [{ args: ["replay-claim", "10"],
    files: { ".zenith/run-state.json": IDLE }, routes: { "POST /v1/replay/claim": ok({ items: [], reason: "none_armed" }) } }] },
  { id: "CX-21", title: "replay-submit with one rejected and an item not yet graded", steps: [{ args: ["replay-submit", "g.json"],
    files: { ".zenith/replay-claim.json": { claim_id: "syn-rc-21", replay_id: "syn-rp-1", kind: "baseline", rubric_version: RV, items: [{ item_id: 1101 }, { item_id: 1102 }] },
      ".zenith/replay/VERSION": RV, "g.json": [{ item_id: 1101, score: 60 }, { item_id: 1102, score: 101 }] },
    routes: { "POST /v1/replay/grades": ok({ accepted: 1, rejected: [{ item_id: 1102, error: "score must be an integer 0-100" }],
      not_yet_graded: [1102], status: "armed" }) } }] },
  { id: "CX-22", title: "replay-submit after the replay closed", steps: [{ args: ["replay-submit", "g.json"],
    files: { ".zenith/replay-claim.json": { claim_id: "syn-rc-22", replay_id: "syn-rp-1", kind: "baseline", rubric_version: RV, items: [{ item_id: 1201 }] },
      ".zenith/replay/VERSION": RV, "g.json": [{ item_id: 1201, score: 60 }] },
    routes: { "POST /v1/replay/grades": { status: 409, json: { error: "no replay is armed" } } } }] },
  { id: "CX-23", title: "an unknown command prints the usage lines", steps: [{ args: ["nope"] }] },
  { id: "CX-24", title: "claim, submit, claim: state files across a sequence", steps: [
    { args: ["claim", "20"], routes: { "POST /v1/queue/claim": ok({ claim_id: "syn-claim-24a", run_id: RUN_ID, rubric_version: RV, remaining: 1, trimmed: 0,
      items: [frozen(1301, "TST"), frozen(1302, "TS2")] }) } },
    { args: ["submit", "grades.json"], files: { "grades.json": [{ item_id: 1301, score: 30, band: "reject", why: "Synthetic why." }] },
      routes: { "POST /v1/grades": ok({ accepted: 1, already_accepted: 0, already: [], results: [{ item_id: 1301 }], rejected: [], warnings: [] }) } },
    { args: ["claim", "20"], routes: { "POST /v1/queue/claim": ok({ claim_id: "syn-claim-24b", run_id: RUN_ID, rubric_version: RV, remaining: 0, trimmed: 0,
      items: [frozen(1302, "TS2")] }) } },
  ] },
];

async function runCase(c) {
  let co = cli.checkout();
  const steps = [];
  for (const s of c.steps) {
    if (s.fresh) co = cli.checkout();
    const pick = (v) => (typeof v === "function" ? v(co) : v || {});
    const r = await cli.runCli(s.args, { checkout: co, files: pick(s.files), routes: pick(s.routes) });
    steps.push({ args: s.args, code: r.code, stdout: r.stdout, stderr: r.stderr, requests: r.requests, files: r.files });
  }
  return { title: c.title, steps };
}

// Two things the CLI does since the record was made (past grades, GRADER.md): both claims end their body with past_grades: 1, and
// the usage names the commands of step 0. Each must be there; it is taken off, and every other byte must equal the record.
const ASKS = ',"past_grades":1}', USAGE = "       zenith.mjs again-claim | again-submit <grades.json>\n";
function sinceRecord(g) {
  const requests = g.requests.map((r) => {
    if (r.method !== "POST" || !["/v1/queue/claim", "/v1/aux/claim"].includes(r.path)) return r;
    assert.ok(r.body.endsWith(ASKS), r.path);
    return { ...r, body: `${r.body.slice(0, -ASKS.length)}}`, headers: r.headers.map(([k, v]) => [k, k === "content-length" ? String(Number(v) - ASKS.length + 1) : v]) };
  });
  if (g.stdout.startsWith("usage:")) assert.ok(g.stdout.endsWith(USAGE));
  return { ...g, requests, stdout: g.stdout.startsWith("usage:") ? g.stdout.slice(0, -USAGE.length) : g.stdout };
}

for (const c of CASES) {
  test(`${c.id} ${c.title}: output, requests and state files equal the record`, async () => {
    const got = await runCase(c);
    if (!RECORD) got.steps = got.steps.map(sinceRecord);
    if (RECORD) { recorded.cases[c.id] = got; return; }
    const want = recorded.cases[c.id];
    assert.ok(want, `${c.id} is in the record`);
    assert.equal(got.steps.length, want.steps.length);
    got.steps.forEach((g, n) => {
      const w = want.steps[n];
      assert.equal(g.stdout, w.stdout, `${c.id} step ${n + 1} stdout`);
      assert.equal(g.stderr, w.stderr, `${c.id} step ${n + 1} stderr`);
      assert.equal(g.code, w.code, `${c.id} step ${n + 1} exit code`);
      assert.deepStrictEqual(g.requests, w.requests, `${c.id} step ${n + 1} requests`);
      assert.deepStrictEqual(g.files, w.files, `${c.id} step ${n + 1} state files`);
      assert.deepStrictEqual(g, w);
    });
  });
}

// The record and the mock answers hold no grounding, cut or raises key, and no printed line reads
// like a grounding line: the record is of the CLI before any of those existed.
test("CX-25 the record holds no grounding, cut or raises key and no grounding-style line", { skip: RECORD }, () => {
  const BANNED_KEYS = new Set(["grounding", "cut", "owner_raises", "raises"]);
  const LINE = /^(GROUNDING|HELD|NOTE\b|SENT AS IS|CUT|MORE)/;
  const keys = [];
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (BANNED_KEYS.has(k)) keys.push(k); walk(x); }
  };
  walk(recorded);
  for (const c of CASES) for (const s of c.steps) {
    for (const v of [s.files, s.routes]) walk(typeof v === "function" ? v({ root: cli.checkout().root }) : v);
  }
  const lines = [];
  for (const c of Object.values(recorded.cases)) for (const s of c.steps) {
    for (const r of s.requests) if (r.body) walk(JSON.parse(r.body));
    for (const l of `${s.stdout}\n${s.stderr}`.split("\n")) if (LINE.test(l.trimStart())) lines.push(l);
  }
  assert.deepEqual(keys, []);
  assert.deepEqual(lines, []);
  assert.equal(Object.keys(recorded.cases).length, 24);
  assert.match(recorded.base, /^[0-9a-f]{40}$/);
});

// The harness itself never hangs: the CLI's stdin is closed at spawn (a CLI that reads stdin sees
// its end at once), and a CLI that never exits is killed after the time limit and the run fails
// with what it printed so far, so a stuck command shows as a failure, not a stalled npm test.
test("the harness closes the CLI's stdin and stops a CLI that never exits", { timeout: 40000 }, async () => {
  const co = cli.checkout();
  const cliPath = join(co.root, "grader", "zenith.mjs");
  writeFileSync(cliPath, [
    "let n = 0;",
    "process.stdin.on('data', (d) => { n += d.length; });",
    "process.stdin.on('end', () => console.log('stdin closed after ' + n + ' bytes'));",
  ].join("\n"));
  const r = await cli.runCli(["stats"], { checkout: co });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "stdin closed after 0 bytes\n");
  writeFileSync(cliPath, ["console.log('started');", "console.error('still going');", "setInterval(() => {}, 1000);"].join("\n"));
  const t0 = Date.now();
  await assert.rejects(cli.runCli(["stats"], { checkout: co, ms: 8000 }), (e) => { // a busy PC needs seconds to start node
    assert.match(e.message, /did not exit within 8000 ms/);
    assert.equal(e.stdout, "started\n");
    assert.equal(e.stderr, "still going");
    // The run fails only once the killed CLI is gone, so its exit is known and the checkout it ran
    // in is free: removing that directory at once (no retries) must work on every platform.
    assert.deepEqual(e.exit, { code: null, signal: "SIGKILL" });
    return true;
  });
  rmSync(co.root, { recursive: true });
  assert.ok(Date.now() - t0 < 20000);
});
