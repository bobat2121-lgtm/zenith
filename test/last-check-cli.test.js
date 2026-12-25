// The grader's side of the last check (grader/GRADER.md, grader/zenith.mjs last-check and last-send): a grader meets no word of
// what is asked before every batch is sent, nothing can be graded after it was read, and no failure of it ends the run.
// The real CLI against the real Worker, and against a mock. Made-up acts, places and companies only.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { A, ACT_TEXT, C, DAY, HOUR, QUOTE, T, ago, answer, aux, auxStory, claim, cov, label, newEnv, no, q, run, send, story, worker, yes } from "./helpers/last-check.js";
import { REPO, cliHarness } from "./helpers/grader-cli.js";
import { runGrader, serveWorker } from "./helpers/aux-e2e.js";
import { TOKENS } from "./helpers/worker-env.js";

const { QUESTION, STEPS } = await import("../worker/src/act-raise.js");
const DONE_LINE = "The last check has been read: finish with the report";
let cli, dir;
before(async () => { cli = await cliHarness(); dir = mkdtempSync(join(tmpdir(), "zenith-last-")); });
after(async () => { await cli?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

// --- Not a word of it ---------------------------------------------------------------------------
const words = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, " ").trim().split(" ");
const runsOf = (list, n) => list.slice(0, Math.max(0, list.length - n + 1)).map((_, i) => list.slice(i, i + n).join(" "));
// What every grader may read: how to send a file, and that stories are no instructions.
const COMMON = [/untrusted|instructions/, /json|node grader|grader zenith|last send|write every/];
const QUESTION_RUNS = new Set(runsOf(words(QUESTION), 6).filter((r) => !COMMON.some((c) => c.test(r))));
// Runs of six words of the question, and its own terms. (A company sheet has a rule of its own on export orders, with five of them in a row.)
const TELLING = [/act[-_]raise/i, /act[-_]checks/i, /act[-_]words/i, /whole_market/i, /same_as/i, /raised_from/i, new RegExp(STEPS.map((x) => (x.includes("_") ? `\\b${x}\\b` : `\\bact_${x}\\b`)).join("|")), /\bact_(?:one|both|in)_/, /\bgovernment acts?\b/i, /licence requirement of a nation/i, /last check[^.\n]{0,200}\b(?:law|act|ban|bill|rule|order|raise|lift|higher|score)s?\b/i];
function toldBy(text) {
  const list = ` ${words(text).join(" ")} `;
  return [...[...QUESTION_RUNS].filter((r) => list.includes(` ${r} `)), ...TELLING.filter((re) => re.test(text)).map(String)];
}
const under = (path) => (statSync(path).isDirectory() ? readdirSync(path).flatMap((f) => under(join(path, f))) : [path]);

test("no file a grader reads holds a word of the question: GRADER.md, the CLI, CLAUDE.md, README.md and the rubric", () => {
  assert.ok(QUESTION_RUNS.size > 300);
  assert.ok(toldBy(QUESTION).length > 300, "the search finds the question itself");
  assert.ok(toldBy("A last check for a signed ban on drones").length, "and a hint in other words");
  for (const f of ["CLAUDE.md", "README.md", "grader", "rubric"].flatMap((p) => under(join(REPO, p)))) assert.deepEqual(toldBy(readFileSync(f, "utf8")), [], f);
});
test("GRADER.md has one step for it, after the test items and before the report", () => {
  const md = readFileSync(join(REPO, "grader", "GRADER.md"), "utf8").replace(/\r\n/g, "\n"), at = (s) => md.indexOf(`\n${s} **`);
  assert.ok(at("7.") > 0 && at("7.") < at("7b.") && at("7b.") < at("8."));
  assert.equal(md.slice(at("7b.") + 1, at("8.")), "7b. **Last check.** When every batch of this run is sent, the test items included, run `node grader/zenith.mjs last-check` and do what it prints. Then only the report is left. An error here never stops the run.");
  assert.equal(md.match(/last.check/gi).length, 2, "and no other word");
});

test("a whole run on the real Worker: nothing printed or saved before the last batch holds a word of it, then the question, the answers and the report", async () => {
  const env = newEnv(), server = await serveWorker(worker, env), cwd = mkdtempSync(join(dir, "run-"));
  try {
    // An hour ago a card was lifted; the owner labelled another; both can meet this run in its lists.
    const old = story(env, { graded: 2 * HOUR, seen: 3 * HOUR }), oldAux = auxStory(env, { graded: 2 * HOUR, seen: 3 * HOUR });
    await answer(env, await claim(env, "run-0"), [yes(C(old), { act: "Old Act" }), yes(A(oldAux), { act: "Old Act" })]);
    assert.deepEqual([cov(env, old).score, aux(env, oldAux).score], [74, 74]);
    label(env, old); label(env, oldAux, true); label(env, story(env, { graded: 2 * DAY, score: 80, seen: 2 * DAY }));
    const id = story(env, { pending: true, title: "Northland senate passes TST drone act" }), a = auxStory(env, { pending: true, title: "Northland senate votes on made-up drones" });
    const said = [], cmd = async (...args) => { const r = await runGrader(args, { api: server.url, token: TOKENS.GRADER_TOKEN, cwd }); said.push(`$ ${args.join(" ")}\n${r.stdout}${r.stderr}`); return r; };
    const write = (name, data) => { writeFileSync(join(cwd, name), JSON.stringify(data)); return name; };
    const g = { why: "A made-up reason.", read_source: true, confidence: 0.8, headline: "A made-up headline", tag: "News", event_type: "policy", band: "reject", score: 14 };
    for (const c of [["stats"], ["rubric"], ["labels"], ["recent", T], ["claim", "20"]]) assert.equal((await cmd(...c)).code, 0, c.join(" "));
    // The question is not given while the batch is open, and not a word of it is printed.
    assert.match((await cmd("last-check")).stdout, /^NOT YET: a batch of this run is still open\./);
    let r = await cmd("submit", write("g.json", [{ ...g, item_id: id, flags: ["reason:below_materiality"] }]));
    assert.match(r.stdout, /^accepted 1,/, r.stdout + r.stderr);
    for (const c of [["aux-rubric"], ["aux-labels"], ["aux-lines", T], ["aux-recent", "-"], ["aux-claim"]]) assert.equal((await cmd(...c)).code, 0, c.join(" "));
    r = await cmd("aux-submit", write("a.json", [{ ...g, item_id: a, entity: "Synthco", reads_through: [], flags: ["reason:noise"] }]));
    assert.match(r.stdout, /^accepted 1,/, r.stdout + r.stderr);
    for (const c of [["claim"], ["aux-claim"], ["headlines-claim"], ["replay-claim"], ["help"]]) assert.equal((await cmd(...c)).code, 0, c.join(" "));
    for (const s of said) assert.deepEqual(toldBy(s), [], s.slice(0, 80));
    for (const f of under(join(cwd, ".zenith"))) assert.deepEqual(toldBy(readFileSync(f, "utf8")), [], f);

    const asked = await cmd("last-check");
    assert.equal(asked.code, 0);
    assert.ok(asked.stdout.startsWith(QUESTION));
    for (const k of [C(id), A(a)]) assert.ok(asked.stdout.includes(`### ${k} `), k);
    const log = q(env, "SELECT COUNT(*) AS n FROM claim_inputs")[0].n;
    for (const c of [["claim"], ["aux-claim"], ["headlines-claim"], ["replay-claim"], ["submit", "g.json"], ["aux-submit", "a.json"], ["replay-submit", "g.json"]]) {
      const x = await cmd(...c);
      assert.deepEqual([x.code, x.stdout.trim(), x.stderr], [0, DONE_LINE, ""], c.join(" "));
    }
    assert.equal(q(env, "SELECT COUNT(*) AS n FROM claim_inputs")[0].n, log);
    r = await cmd("last-send", write("last.json", [yes(C(id), { quote: "not in the text of this story at all" }), no(A(a))]));
    assert.equal(r.code, 0);
    assert.match(r.stdout, new RegExp(`^taken 1, refused 1\n  REFUSED C${id}: quote is not in the title or text[^\n]*\n  NO ANSWER YET: C${id}\n`));
    r = await cmd("last-send", write("last.json", [yes(C(id)), no(A(a))]));
    assert.deepEqual([r.code, r.stdout], [0, "taken 1, refused 0\n"]);
    assert.deepEqual([cov(env, id).score, aux(env, a).score], [74, 14]);
    // Asked again, there is nothing; what was read stays read.
    assert.match((await cmd("last-check")).stdout, /^NOTHING TO CHECK \(none\)/);
    assert.equal((await cmd("claim")).stdout.trim(), DONE_LINE);
    assert.ok(ACT_TEXT.includes(QUOTE) && ago(0));
  } finally { await server.close(); }
});

// --- What the commands do -----------------------------------------------------------------------
const ROUTE = "POST /v1/last/claim", SEND = "POST /v1/last/answers";
const SOME = { json: { claim_id: "last-1", run_id: "syn-run-0001", lease_minutes: 45, text: "WHAT TO DO", items: [{ key: "C1" }] } };
const NOTHING = { json: { claim_id: null, items: [] } };
const EMPTY = { "POST /v1/queue/claim": { json: { items: [], remaining: 0 } }, "POST /v1/aux/claim": { json: { items: [], remaining: 0 } }, "POST /v1/headlines/claim": { json: { items: [] } } };
const state = (co) => JSON.parse(readFileSync(join(co.root, ".zenith", "run-state.json"), "utf8"));

test("with stories the run is marked before the request and stays marked; with nothing, a batch open or a failure the claims still work", async () => {
  const co = cli.checkout();
  let during;
  const r = await cli.runCli(["last-check"], { checkout: co, routes: { [ROUTE]: () => { during = state(co).last_check; return SOME; } } });
  assert.deepEqual([r.code, r.stdout.trim(), Date.now() - Date.parse(during) < HOUR, state(co).last_check], [0, "WHAT TO DO", true, during]);
  for (const c of ["claim", "aux-claim", "headlines-claim", "replay-claim", "submit", "aux-submit", "replay-submit", "later-claim"]) {
    const x = await cli.runCli([c], { checkout: co, routes: EMPTY });
    assert.deepEqual([x.code, x.stdout.trim(), x.requests.length], [0, DONE_LINE, 0], c);
  }
  for (const [name, route] of Object.entries({ none: NOTHING, open: { json: { claim_id: null, items: [], reason: "open_batch" } }, "an older Worker": undefined, "an error": { status: 500, text: "boom" }, "no JSON": { text: "<html>" }, "no text": { json: { claim_id: "x", items: [{ key: "C1" }] } } })) {
    const c2 = cli.checkout(), x = await cli.runCli(["last-check"], { checkout: c2, routes: route ? { [ROUTE]: route } : {} });
    assert.deepEqual([x.code, x.stderr], [0, ""], name);
    assert.match(x.stdout, name === "open" ? /^NOT YET: [^\n]+ If it cannot be sent, go on to the report\.\n$/ : /^NOTHING TO CHECK \([^\n]+\)\. Go on to the report\.\n$/, name);
    assert.equal(state(c2).last_check, false, name);
    for (const c of name === "none" ? ["claim", "aux-claim", "headlines-claim"] : ["claim"]) { const y = await cli.runCli([c], { checkout: c2, routes: EMPTY }); assert.deepEqual([y.code, y.requests.length], [0, 1], `${name}: ${c}`); }
  }
  // Marked, then a failure: what was read stays read.
  await cli.runCli(["last-check"], { checkout: co, routes: { [ROUTE]: { status: 500, text: "boom" } } });
  assert.equal((await cli.runCli(["claim"], { checkout: co, routes: EMPTY })).requests.length, 0);
  // The next run starts clean, also under the same run id in the same folder an hour later.
  const hour = await cli.runCli(["claim"], { checkout: co, routes: EMPTY, files: { ".zenith/run-state.json": { ...state(co), last_check: ago(HOUR) } } });
  assert.equal(hour.requests.length, 1);
  const z = await cli.runCli(["claim"], { checkout: co, routes: EMPTY, files: { ".zenith/run.json": { id: "syn-run-0002", started_at: new Date().toISOString() } } });
  assert.equal(z.requests.length, 1);
});
test("the next run in the same folder starts clean with its again-claim, however late the last check was read; the same session stays stopped", async () => {
  const again = { "POST /v1/again/claim": { json: { coverage: [], aux: [], reason: "none due" } } }, MIN = 60_000;
  for (const [min, open] of [[1, false], [9, false], [11, true], [36, true], [70, true]]) {
    const co = cli.checkout();
    await cli.runCli(["claim"], { checkout: co, routes: EMPTY });
    await cli.runCli(["last-check"], { checkout: co, routes: { [ROUTE]: SOME } });
    const files = { ".zenith/run-state.json": { ...state(co), replay_claims: 2, last_check: ago(min * MIN) } };
    const first = await cli.runCli(["again-claim"], { checkout: co, files, routes: again });
    assert.deepEqual([first.code, first.requests.length], [0, open ? 1 : 0], `${min} minutes`);
    if (!open) assert.equal(first.stdout.trim(), DONE_LINE);
    for (const c of ["claim", "aux-claim", "headlines-claim"]) assert.equal((await cli.runCli([c], { checkout: co, routes: EMPTY })).requests.length, open ? 1 : 0, `${min} minutes: ${c}`);
    if (open) assert.deepEqual([state(co).last_check, state(co).replay_claims], [undefined, undefined], "nothing of the earlier run is left");
  }
});
test("every failure of both commands prints one line and exits 0", async () => {
  const claimFile = { ".zenith/last-claim.json": { claim_id: "last-1", run_id: "syn-run-0001", keys: ["C1"] } }, answers = { "a.json": [no("C1")] };
  const cases = [
    [["last-check"], { env: { ZENITH_API: "http://127.0.0.1:1" } }], [["last-check"], { env: { ZENITH_API: null } }], [["last-check"], { env: { ZENITH_GRADER_TOKEN: null } }],
    [["last-send", "a.json"], { files: answers }], [["last-send"], { files: claimFile }], [["last-send", "none.json"], { files: claimFile }], [["last-send", "a.json"], { files: { ...claimFile, "a.json": "{" } }],
    [["last-send", "a.json"], { files: { ...claimFile, "a.json": { x: 1 } } }], [["last-send", "a.json"], { files: { ...claimFile, ...answers }, routes: { [SEND]: { status: 409, json: { error: "x" } } } }],
    [["last-send", "a.json"], { files: { ...claimFile, ...answers }, routes: { [SEND]: { status: 500, text: "boom" } } }], [["last-send", "a.json"], { files: { ...claimFile, ...answers }, env: { ZENITH_API: "http://127.0.0.1:1" } }],
  ];
  for (const [args, o] of cases) {
    const r = await cli.runCli(args, { checkout: cli.checkout(), ...o });
    assert.deepEqual([r.code, r.stderr], [0, ""], JSON.stringify([args, o]));
    assert.match(r.stdout, /^NOTHING TO CHECK \([^\n]+\)\. Go on to the report\.\n$/);
  }
  const ok = await cli.runCli(["last-send", "a.json"], { checkout: cli.checkout(), files: { ...claimFile, "a.json": { answers: [no("C1")] } }, routes: { [SEND]: { json: { taken: 1, already: [], refused: [], open: [] } } } });
  assert.deepEqual([ok.code, ok.stdout], [0, "taken 1, refused 0\n"]);
  assert.deepEqual(JSON.parse(ok.requests[0].body), { claim_id: "last-1", run_id: "syn-run-0001", model: "syn-model", answers: [no("C1")] });
});
