// The main Zenith's earnings card stays as it is whatever a private copy's settings add: its claims, their limits, the
// answers to its summaries, the stored cards and the routine's instructions, byte for byte.
// test/fixtures/earnings/owner-card.json was written by the code before a copy had a card of its own. A change made to
// the main Zenith's card on purpose changes that file in the same step.
// Synthetic rows only (TST, syn_aux, Testco, a made-up sheet).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hookJsonImports, zenithDb } from "./helpers/worker-env.js";
import { seedVerifyEvent, addVerifyText, verifySummaryFor } from "./helpers/earnings-cli.js";

hookJsonImports();
const API = await import("../worker/src/earnings-api.js");
const { limitsFor, cardMarkdown, FORMATS } = await import("../worker/src/earnings-format.js");
const FIXTURE = new URL("./fixtures/earnings/owner-card.json", import.meta.url);
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const SHEET = "---\nticker: TST\nname: Testco Corp.\n---\n\n## What the stock trades on\n\nWidget orders.\n\n## Drivers\n\nMargins.\n\n## Catalyst calendar\n\n- 2026-05-05: results\n\n## Grader notes\n\nLeft out.\n";
const sha = (s) => createHash("sha256").update(s.replace(/\r\n/g, "\n")).digest("hex");
const post = (path, body) => new Request(`https://zenith.test${path}`, { method: "POST", body: JSON.stringify(body) });

async function ownerAnswers() {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  const env = { DB: zenithDb(), EARNINGS: "summarize" }, out = { limits: { coverage: limitsFor("coverage"), aux: limitsFor("aux") }, formats: FORMATS, runs: {} };
  try {
    for (const [pipeline, subject, ticker] of [["coverage", "TST", "TST"], ["aux", "syn_aux", null]]) {
      const { event } = seedVerifyEvent(env.DB, { pipeline, subject, ticker });
      for (const stage of ["first_take", "full"]) {
        if (stage === "full") addVerifyText(env.DB, event, "transcript");
        const claim = await (await API.earningsClaim(env, post("/v1/earnings/claim", { event_id: event }), { companies: { TST: SHEET } })).text();
        const summary = verifySummaryFor(`${pipeline}-${stage.replace("_", "-")}.json`, event);
        const answer = await (await API.earningsSummary(env, post("/v1/earnings/summary", { claim_id: JSON.parse(claim).claim_id, summary }))).text();
        const card = env.DB.rows("SELECT card_json FROM earnings_summaries ORDER BY id DESC LIMIT 1")[0].card_json;
        out.runs[`${pipeline} ${stage}`] = { claim, answer, card, markdown: cardMarkdown(JSON.parse(card)) };
        mock.timers.setTime(Date.now() + 1000);
      }
    }
  } finally { uuid.mock.restore(); mock.timers.reset(); }
  const file = (p) => sha(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));
  out.instructions = { "earnings/EARNINGS.md": file("earnings/EARNINGS.md"), "earnings/earnings.mjs": file("earnings/earnings.mjs") };
  return JSON.parse(JSON.stringify(out));
}

test("the main Zenith's claims, limits, answers, cards and instructions are byte for byte what they were", async () => {
  const got = await ownerAnswers();
  const want = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.deepEqual(Object.keys(got.runs), ["coverage first_take", "coverage full", "aux first_take", "aux full"]);
  for (const [k, w] of Object.entries(want.runs)) for (const f of Object.keys(w)) assert.equal(got.runs[k][f], w[f], `${k}: ${f}`);
  assert.deepEqual(got, want);
});
