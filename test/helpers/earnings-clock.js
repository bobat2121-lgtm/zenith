// Earnings ticks on a virtual clock (node:test mock.timers, Date only): Date starts at the tick's scheduled time and the
// wait between two requests to a host moves it forward instead of sleeping, so the time the tick has left shrinks as it
// would in production and no test waits for real. slow(fetchImpl, ms): each request also takes ms of virtual time.
import { mock } from "node:test";

export const advance = (ms) => { mock.timers.setTime(Date.now() + ms); };
export const virtualSleep = async (ms) => { advance(ms); };

// fn() with Date mocked at `now` (and reset afterwards).
export async function onVirtualClock(now, fn) {
  mock.timers.enable({ apis: ["Date"], now });
  try { return await fn(); } finally { mock.timers.reset(); }
}

// earningsTick(env, opts) on the virtual clock started at opts.now; opts.sleep replaces the virtual wait.
export function virtualTick(earningsTick, env, opts = {}) {
  return onVirtualClock(opts.now, () => earningsTick(env, { sleep: virtualSleep, ...opts }));
}

export const slow = (fetchImpl, ms) => Object.assign(async (url, init) => { advance(ms); return fetchImpl(url, init); }, fetchImpl);
