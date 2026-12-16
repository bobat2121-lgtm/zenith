// The pause that requests to sec.gov really keep (excerpt.js secPace). Exports only.
import assert from "node:assert/strict";
import { hookJsonImports } from "./worker-env.js";

hookJsonImports();
const { secPace } = await import("../../worker/src/excerpt.js");

// The milliseconds between two requests to sec.gov that are both ready to go, on a clock the test moves.
export async function measuredGap(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  try {
    const wait = async () => {
      let done = false, ms = 0;
      secPace().then(() => { done = true; });
      for (;;) {
        for (let i = 0; i < 5; i++) await Promise.resolve();
        if (done) return ms;
        assert.ok(ms < 120_000, "the pace never lets the request go");
        t.mock.timers.tick(10);
        ms += 10;
      }
    };
    await wait(); // the one before may still hold this one back
    return await wait();
  } finally { t.mock.timers.reset(); }
}
