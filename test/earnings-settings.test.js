// The settings of the earnings stage: unset or unreadable is what the main Zenith does.
import test from "node:test";
import assert from "node:assert/strict";
import { earningsCard, earningsMs, earningsRetryMin } from "../worker/src/earnings-settings.js";

test("the earnings settings: a copy's values are taken, everything else is the main Zenith's", () => {
  const all = (env) => [earningsCard(env), earningsMs(env), earningsRetryMin(env)];
  for (const env of [undefined, {}, { EARNINGS_CARD: "", EARNINGS_MS: "", EARNINGS_RETRY_MIN: "" }, { EARNINGS_CARD: "five", EARNINGS_MS: "11999", EARNINGS_RETRY_MIN: "-1" },
    { EARNINGS_CARD: "owner", EARNINGS_MS: "120001", EARNINGS_RETRY_MIN: "1441" }, { EARNINGS_MS: "50e3", EARNINGS_RETRY_MIN: "1.5" }]) assert.deepEqual(all(env), ["owner", 12_000, 0], JSON.stringify(env));
  assert.deepEqual(all({ EARNINGS_CARD: " Seven_Four ", EARNINGS_MS: "50000", EARNINGS_RETRY_MIN: "60" }), ["seven_four", 50_000, 60]);
});
