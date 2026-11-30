// Grade ledger: the admin actions of POST /v1/admin/ledger (admin token only; index.js audits a real
// run with its numeric fields). Dispatch by body.action:
//   backfill_inputs, backfill_events: ledger-backfill.js (dry run unless dry_run is false)
//   reconcile: every daily check for one day (ledger-checks.js; dry run unless dry_run is false)
//   report: one row for the backup or reachable tile (ledger-checks.js; always writes, so always audited)
//   triage_backfill: one page of skipped rows scored by triage.js (dry run unless dry_run is false)
//   recall_check: the weekly recall check for one week (recall-standing.js; dry run unless dry_run is false)
// Every answer is { error } (index.js answers 400) or carries action and dry_run (a boolean), so a
// real run is always audited under ledger-<action>. A real run that failed part way answers 400 with
// error, action, dry_run false and the counts of what landed, and is audited too. Counts only.
import { backfillInputs, backfillEvents } from "./ledger-backfill.js";
import { reconcile, reportCheck } from "./ledger-checks.js";
import { triageBackfill } from "./triage.js"; // TRIAGE: triage_backfill
import { recallCheck } from "./recall-standing.js"; // RECALL_CHECK: recall_check

const ACTIONS = { backfill_inputs: backfillInputs, backfill_events: backfillEvents, reconcile, report: reportCheck, triage_backfill: triageBackfill,
  recall_check: recallCheck };

// deps: what an action needs from index.js (reconcile: the feeds, tickers and muted list of the valve count;
// none of the backfills needs any).
export async function ledgerAdmin(env, body, deps = {}) {
  const action = typeof body?.action === "string" ? body.action : "";
  if (!Object.hasOwn(ACTIONS, action)) return { error: "unknown action" };
  try {
    const r = await ACTIONS[action](env, body, deps);
    if (!r || typeof r !== "object") return { error: `ledger ${action}: no answer` };
    if (r.error) {
      const error = String(r.error).slice(0, 200);
      // A real run that failed after some of its writes landed: the error keeps the counts of what did.
      return r.dry_run === false ? { ...r, error, action, dry_run: false } : { error };
    }
    return { ...r, action, dry_run: r.dry_run !== false };
  } catch (e) {
    return { error: `ledger ${action} failed: ${String(e?.message ?? e).slice(0, 200)}` };
  }
}
