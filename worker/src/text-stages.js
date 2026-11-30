// The text stages of the 5-minute cron: one call at the very end of index.js scheduled(), after the
// daily checks, so nothing here can delay or change an earlier stage (the excerpt pass, the aux
// reader, the held-row release, the brief store, push, the SEC party pass).
//   document store  docStoreTick (doc-store.js; switch DOC_STORE): the reads this isolate stashed,
//                   then the feed texts.
// Silent: no console.log line (the cron's log order is pinned); a stage that throws warns once and is
// counted in the answer. Never throws.
import { docStoreTick } from "./doc-store.js";

const warned = new Set();
function warnOnce(stage, e) {
  try {
    if (warned.has(stage)) return;
    warned.add(stage);
    console.warn(`text stages: ${stage} unavailable`, String(e?.message ?? e).slice(0, 200));
  } catch { /* never throws */ }
}

export async function textStages(env, { now = Date.now() } = {}) {
  const out = {};
  try { out.docs = await docStoreTick(env, { now }); } catch (e) { warnOnce("document store", e); out.docs = { error: 1 }; }
  return out;
}
