// The pause between requests to sec.gov, one for the whole isolate. Imports nothing.
// sec.gov fair access allows 10 requests a second. Requests to it start at
// least secGap apart (SEC_GAP_MS unless bound) in this isolate (under 7 a second, whatever the
// concurrency), and the cron's SEC pass stands aside while an admin refresh
// holds the lease (refreshSecExcerpts), so the two never add up.
const SEC_GAP_MS = 150;
// The variable SEC_GAP_MS lengthens the gap, so several Zeniths together stay under SEC's limit: a private copy
// (COPY_ID set) waits COPY_SEC_GAP_MS unless it says otherwise. Anything that is not a whole number from 150 to 60000
// reads as the default. copy-guard.js binds it at the start of every request and tick.
const COPY_SEC_GAP_MS = 5000;
export let secGap = SEC_GAP_MS;
export function bindSecGap(env) {
  const v = String(env?.SEC_GAP_MS ?? "").trim();
  const n = /^\d{3,5}$/.test(v) ? Number(v) : 0;
  secGap = n >= SEC_GAP_MS && n <= 60_000 ? n : env?.COPY_ID ? COPY_SEC_GAP_MS : SEC_GAP_MS;
  return secGap;
}
// The gap runs from the previous request's actual start: a waiter that wakes
// late, or alongside another, checks again before it goes.
let secNextStart = 0;
export async function secPace() {
  for (;;) {
    const now = Date.now();
    if (now >= secNextStart) { secNextStart = now + secGap; return; }
    await new Promise((resolve) => setTimeout(resolve, secNextStart - now));
  }
}
