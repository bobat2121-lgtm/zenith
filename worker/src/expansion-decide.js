// The expansion decision core (round 5, Part D), as a leaf module: the decision lists, the
// allowed actions by status, the refusal texts and decideCandidate, the read and guarded update
// that POST /v1/expansion/decide runs. expansion.js re-exports these names and its route calls
// decideCandidate, so the route's responses, SQL and audit row are unchanged. The phase 4
// recommender (and its decide route) call decideCandidate without importing expansion.js, which
// reaches ingest.js.
// Imports ./lib.js (nowIso) and ./covered.json (data) only.
//
//   decideCandidate(db, { id, action, reason, note, tickers, expect? }, role)
//     -> { ok: true, id, status, was, decision } | { ok: false, code, error } | { ok: false, missingTable: true }
//     The input is already validated by the caller. Writes the candidate row only: no audit row, no
//     meta key (each caller audits its own action). expect: the status the caller read earlier; the
//     decision then runs only while the row is still in it (else a "changed meanwhile" refusal). The
//     expansion route passes none, and its statements and binds are as before.
import COVERED from "./covered.json";
import { nowIso } from "./lib.js";

export const DECISION_ACTIONS = ["approve", "reject", "reopen"];
// D2: why the owner rejected a candidate; mirrored in the app. A copy of expansion.js's list (the app's
// test reads that file's line), checked equal by test/recs-imports.test.js.
export const REJECT_REASONS = ["not_relevant", "wrong_name", "duplicate", "already_tracked", "too_small", "no_free_source"];

// Copies of expansion.js's helpers of the same names (test/recs-imports.test.js checks they agree).
export const coveredList = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === "string")
  .map((x) => x.trim().toUpperCase()).filter((x) => COVERED.tickers.includes(x)))].sort();
export const parse = (text, fallback) => { try { const v = JSON.parse(text); return v ?? fallback; } catch { return fallback; } };
export const isMissingTable = (e) => /no such table/i.test(String(e?.message || e));

// What the owner may do with a row in this status (C4).
export function allowedActions(status) {
  return { pending: ["approve", "reject"], approved: ["reject"], rejected: ["approve"], known: ["reopen"], compiled: [] }[status] || [];
}

// C4 as refusals: null when the action may run, else the error text.
export function decisionRefusal(row, action) {
  const id = row.id;
  if (row.status === "compiled") return `candidate ${id} is compiled into the build list: it takes no more decisions`;
  if (row.status === "known" && action !== "reopen") return `candidate ${id} already has its own source: reopen it first (Not the same company), then ${action}`;
  if (action === "reopen" && row.status !== "known") return `only a known candidate can be reopened; candidate ${id} is ${row.status}`;
  if (action === "approve" && row.status === "approved") return `candidate ${id} is already approved`;
  if (action === "reject" && row.status === "rejected") return `candidate ${id} is already rejected`;
  return null;
}

const NEXT = { approve: "approved", reject: "rejected", reopen: "pending" };

// tickers: the validated body tickers, or null (approve then takes the row's covered tickers).
export async function decideCandidate(db, { id, action, reason = null, note = null, tickers: tk = null, expect = null }, role) {
  let row;
  try {
    row = await db.prepare("SELECT id, status, tickers, decisions FROM expansion_candidates WHERE id = ?").bind(id).first();
  } catch (e) {
    if (isMissingTable(e)) return { ok: false, missingTable: true };
    throw e;
  }
  if (!row) return { ok: false, code: 404, error: `unknown candidate ${id}` };
  const meanwhile = () => ({ ok: false, code: 409, error: `candidate ${id} changed meanwhile (read as ${expect}): not changed from here` });
  if (expect != null && row.status !== expect) return meanwhile();
  const refusal = decisionRefusal(row, action);
  if (refusal) return { ok: false, code: 400, error: refusal };
  const tickers = action === "approve" ? (tk ?? coveredList(parse(row.tickers, []))) : tk;
  const decision = { at: nowIso(), by: role, action, reason, note, tickers };
  const status = NEXT[action];
  const r = await db.prepare(
    "UPDATE expansion_candidates SET status = ?, decisions = json_insert(decisions, '$[#]', json(?)) WHERE id = ? AND status = ?",
  ).bind(status, JSON.stringify(decision), id, expect ?? row.status).run();
  if (!r.meta?.changes && expect != null) return meanwhile();
  if (!r.meta?.changes) return { ok: false, code: 400, error: `candidate ${id} changed while deciding: reload and try again` };
  return { ok: true, id, status, was: row.status, decision };
}
