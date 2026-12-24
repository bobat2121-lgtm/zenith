// test: a copy has one place read once, before it asks for it as a source (propose.js).
//
// Answers: { result: "ok", items, reader, addresses? }, { result: "refused", reason, words } or { result: "wait", words },
// which means that nothing was read: ask again in a minute.
//   items      what stands there now, at most 100 of { title, url, date, text }; date or text can be null
//   reader     { adapter, endpoint, config }: what to propose
//   addresses  every address on the page, given when an item has no date
//
// The place is always read, also when the copy or anyone else follows it, and nothing is stored. A place the pool could
// not read is "unreadable". Every other reason, and the hold, read as in propose.js.
import { whoAsks, guarded, holdFor } from "./auth.js";
import { POOL_CALL_MS, WAIT, askPool, fault, forPool, refused, saidOf } from "./propose.js";

export function test(env, props, args, { poolMs = POOL_CALL_MS } = {}) {
  return guarded("test", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const hold = holdFor(env, copy);
    if (hold) return hold;
    const src = args?.source, wrong = fault(src);
    if (wrong) return refused(wrong);
    const read = await askPool("test", () => env.POOL_REGISTRY.testRead(forPool(src)), poolMs);
    if (read?.ok === true && Array.isArray(read.items)) {
      return { result: "ok", items: read.items, reader: read.reader, ...(Array.isArray(read.addresses) ? { addresses: read.addresses } : {}) };
    }
    if (read?.ok !== false || read.reason === "wait") return WAIT;
    return refused(read.reason === "probe_failed" ? "unreadable" : saidOf(read.reason));
  });
}
