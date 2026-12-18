// The coverage claimable predicate, in one place (phase 2, golden-set replay).
// index.js claim() and replay.js (the live_coverage check before any replay
// claim) both use it, so a replay never runs while a live coverage row is
// claimable. The SQL is string-identical to the predicate the claim used inline:
// pending, or claimed with an expired lease; not a bill item still inside its
// autonomy-lines hold (bill-lines.js BILL_HOLD_SQL); not a held row (lib.js
// HELD_SQL: admitted by the arrival gate, not yet released by budget.js).
//   nowP:    the SQL parameter holding the current time ("?3")
//   cutoffP: the SQL parameter holding now minus HOLD_MINUTES ("?5")
import { HELD_SQL } from "./lib.js";
import { BILL_HOLD_SQL } from "./bill-lines.js";

export function coverageClaimableSql(nowP, cutoffP) {
  return `(state='pending' OR (state='claimed' AND claimed_until < ${nowP})) AND ${BILL_HOLD_SQL(cutoffP)} AND NOT ${HELD_SQL()}`;
}

// The auxiliary claim's predicate (auxiliary.js auxClaim), in one place with its
// two holds, so the replay claim's live_aux check (replay.js) counts only rows
// the aux claim could hand out. Strings identical to the ones auxClaim used inline.
// ROUTE_NAMED (switch on): a coverage-subject row without text whose Coverage stub is not_named and not read yet
// waits up to STUB_READ_HOLD_MINUTES after it was stored, for enrich to read the stub's page (excerpt.js).
// Never a war.gov contract paragraph row (WARGOV_PARAGRAPH_KEY): its stub's page is a war.gov article the Worker is
// refused, so the read adds nothing and the row would only wait. Its paragraph is already in the title.
// p: the bound parameter holding the cutoff. One string: the aux claim, the replay's live_aux check (replay.js), the
// queue counts (ops-health.js) and the grader fire's readiness (grader-fire.js) all call this function.
export const STUB_READ_HOLD_MINUTES = 45;
export const WARGOV_PARAGRAPH_KEY = "wargov_contracts_matched";
export const auxStubHoldSql = (p) => `(i.coverage_subject = 1 AND i.excerpt IS NULL AND i.ingested_at > ${p} AND i.source_key != '${WARGOV_PARAGRAPH_KEY}'
                      AND EXISTS (SELECT 1 FROM items c WHERE c.nm_rowid = i.nm_rowid AND c.state = 'skipped' AND c.skip_reason = 'not_named'
                                  AND c.excerpt_status IS NULL))`;
// AUX_TEXT_SHOW=1: a row with no feed text and no page read yet waits AUX_TEXT_HOLD_MINUTES (aux-text.js).
// Never a war.gov digest or contract paragraph row: aux-text.js never reads their pages (the paragraph row's page is
// the war.gov article the Worker is refused), so the hold would only delay them.
// a: the table alias with its dot; p: the bound parameter holding the cutoff.
export const auxTextHoldSql = (a, p) => `(${a}excerpt_status IS NULL AND ${a}page_status IS NULL AND ${a}source_key != 'wargov_contracts'
  AND ${a}source_key != '${WARGOV_PARAGRAPH_KEY}'
  AND COALESCE(${a}released_at, ${a}ingested_at) > ${p})`;
// The rows (alias i) the aux claim could take: pending or with a lapsed lease, not held, not a war.gov digest
// inside its hold, not out of attempts (the claim skips those first), and the text and stub holds when their
// switches are on. nowP, wargovP, attemptsP, holdP (show) and stubP (named): the bound parameters.
export function auxClaimableSql({ nowP, wargovP, attemptsP, show = false, holdP, named = false, stubP }) {
  return `(i.state='pending' OR (i.state='claimed' AND i.claimed_until < ${nowP}))
        AND NOT ${HELD_SQL("i.")}
        AND NOT (i.source_key = 'wargov_contracts' AND i.excerpt_status IS NULL AND i.nm_first_seen > ${wargovP})
        AND NOT (i.attempts >= ${attemptsP} AND (i.claimed_until IS NULL OR i.claimed_until < ${nowP}))${show ? `
        AND NOT ${auxTextHoldSql("i.", holdP)}` : ""}${named ? `
        AND NOT ${auxStubHoldSql(stubP)}` : ""}`;
}
