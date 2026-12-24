// change: a copy changes one source it follows. source_key is the key it got from propose, or one of its own list.
//
//   resume           a paused source delivers again, from where it stopped. One the copy had asked for and removed comes
//                    back in the same way, with its old dates.
//   pause, remove    only a source the copy asked for itself. One of its list is the list's: the next publish would
//                    switch it on again.
//   take_everything  no words here any more, also after a later publish. The copy then tests its own words.
//
// Answers: { result: "changed", before: { status, words, whole } }, the subscription as it was, also when nothing had to
// change; { result: "refused", reason, words }; or { result: "wait", words }, only for a resume after a removal.
// before.words are the words that decided what came, or null. They stay in the answer when take_everything is sent
// again, because the first answer may have been lost.
//
// not_followed reads the same for a source nobody has, one that others follow, one of the copy's list where only its own
// can change, and one that is removed already.
import { whoAsks, guarded, holdFor } from "./auth.js";
import { POOL_CALL_MS, WAIT, askPool, refused } from "./propose.js";

export const SQL = {
  followed: "SELECT status, origin, terms_json, terms_before, whole_at FROM subscriptions WHERE copy_id = ?1 AND source_key = ?2",
  resume: `UPDATE subscriptions SET status = CASE origin WHEN 'ask' THEN 'trial' ELSE 'active' END
   WHERE copy_id = ?1 AND source_key = ?2 AND (status = 'paused' OR (status = 'removed' AND origin = 'ask'))`,
  pause: "UPDATE subscriptions SET status = 'paused' WHERE copy_id = ?1 AND source_key = ?2 AND origin = 'ask' AND status IN ('trial','active')",
  remove: "UPDATE subscriptions SET status = 'removed' WHERE copy_id = ?1 AND source_key = ?2 AND origin = 'ask' AND status != 'removed'",
  // ?3 now
  take_everything: `UPDATE subscriptions SET whole_at = COALESCE(whole_at, ?3), terms_before = COALESCE(terms_json, terms_before), terms_json = NULL
   WHERE copy_id = ?1 AND source_key = ?2 AND status != 'removed'`,
};
const DO = new Set(["resume", "pause", "remove", "take_everything"]);

const wordsOf = (json) => { try { const list = JSON.parse(json ?? "null"); return Array.isArray(list) ? list : null; } catch { return null; } };

// Whether this row can be changed in this way; if not, the copy does not follow the source.
function canChange(row, what) {
  if (!row) return false;
  if (row.origin !== "ask") return row.status !== "removed" && what !== "pause" && what !== "remove";
  return row.status !== "removed" || what === "resume";
}

export function change(env, props, args, { now = Date.now(), poolMs = POOL_CALL_MS } = {}) {
  return guarded("change", async () => {
    const copy = await whoAsks(env, props, args?.token);
    if (!copy) return null;
    const hold = holdFor(env, copy);
    if (hold) return hold;
    const db = env.DB, key = args?.source_key, what = args?.do;
    if (!DO.has(what)) return refused("unsupported");
    if (typeof key !== "string") return refused("not_followed");
    const followed = () => db.prepare(SQL.followed).bind(copy, key);
    const first = await followed().first();
    if (!canChange(first, what)) return refused("not_followed");
    // While nobody followed it the pool may have stopped the source. It does not start by itself.
    if (first.status === "removed") {
      const started = await askPool("change", () => env.POOL_REGISTRY.setState({ key, status: "active" }), poolMs);
      if (!started) return WAIT;
      if (started.ok !== true) return refused("needs_review");
    }
    const [was] = await db.batch([followed(),
      db.prepare(SQL[what]).bind(copy, key, ...(what === "take_everything" ? [new Date(now).toISOString()] : []))]);
    const row = was.results[0];
    if (!canChange(row, what)) return refused("not_followed");
    return { result: "changed", before: { status: row.status, words: wordsOf(row.terms_json ?? row.terms_before), whole: row.whole_at !== null } };
  });
}
