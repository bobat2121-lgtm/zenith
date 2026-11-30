// Grade ledger: the admin actions of POST /v1/admin/ledger (admin token only; index.js audits a real
// run with its numeric fields). Dispatch by body.action:
//   backfill_inputs, backfill_events: ledger-backfill.js (dry run unless dry_run is false)
// Every answer is { error } (index.js answers 400) or carries action and dry_run (a boolean), so a
// real run is always audited under ledger-<action>. Answers hold counts only.
import { backfillInputs, backfillEvents } from "./ledger-backfill.js";

const ACTIONS = { backfill_inputs: backfillInputs, backfill_events: backfillEvents };

// deps: what an action needs from index.js (none of the backfills does).
export async function ledgerAdmin(env, body, deps = {}) {
  const action = typeof body?.action === "string" ? body.action : "";
  if (!Object.hasOwn(ACTIONS, action)) return { error: "unknown action" };
  try {
    const r = await ACTIONS[action](env, body, deps);
    if (!r || typeof r !== "object") return { error: `ledger ${action}: no answer` };
    if (r.error) return { error: String(r.error).slice(0, 200) };
    return { ...r, action, dry_run: r.dry_run !== false };
  } catch (e) {
    return { error: `ledger ${action} failed: ${String(e?.message ?? e).slice(0, 200)}` };
  }
}
