-- 0054: the evidence seal (evaluation redesign step 2). The six evidence tables of 0030 and the rubric texts'
-- index (rule_manifests) become append-only: every stored rubric copy, claim input, stamp, event, refusal and
-- grader read stays exactly as written, so a test can grade a stored rubric copy and trust it.
-- Additive only: 14 triggers, the 12 names worker/src/ledger.js EVIDENCE_SEAL_TRIGGERS expects (the ledger's
-- evidence_seal tile turns ok once they exist) and rule_manifests_no_update / rule_manifests_no_delete.
-- ledger.js writes these tables insert-only (INSERT ... ON CONFLICT DO NOTHING), so no writer changes.
-- Same form as 0030's triggers. No row is written. Public repo: schema only.
CREATE TRIGGER IF NOT EXISTS ledger_texts_no_update BEFORE UPDATE ON ledger_texts
BEGIN SELECT RAISE(ABORT, 'ledger_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_texts_no_delete BEFORE DELETE ON ledger_texts
BEGIN SELECT RAISE(ABORT, 'ledger_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS claim_inputs_no_update BEFORE UPDATE ON claim_inputs
BEGIN SELECT RAISE(ABORT, 'claim_inputs is append-only'); END;
CREATE TRIGGER IF NOT EXISTS claim_inputs_no_delete BEFORE DELETE ON claim_inputs
BEGIN SELECT RAISE(ABORT, 'claim_inputs is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grade_stamps_no_update BEFORE UPDATE ON grade_stamps
BEGIN SELECT RAISE(ABORT, 'grade_stamps is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grade_stamps_no_delete BEFORE DELETE ON grade_stamps
BEGIN SELECT RAISE(ABORT, 'grade_stamps is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grade_events_no_update BEFORE UPDATE ON grade_events
BEGIN SELECT RAISE(ABORT, 'grade_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grade_events_no_delete BEFORE DELETE ON grade_events
BEGIN SELECT RAISE(ABORT, 'grade_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grade_submissions_no_update BEFORE UPDATE ON grade_submissions
BEGIN SELECT RAISE(ABORT, 'grade_submissions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grade_submissions_no_delete BEFORE DELETE ON grade_submissions
BEGIN SELECT RAISE(ABORT, 'grade_submissions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grader_reads_no_update BEFORE UPDATE ON grader_reads
BEGIN SELECT RAISE(ABORT, 'grader_reads is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grader_reads_no_delete BEFORE DELETE ON grader_reads
BEGIN SELECT RAISE(ABORT, 'grader_reads is append-only'); END;
CREATE TRIGGER IF NOT EXISTS rule_manifests_no_update BEFORE UPDATE ON rule_manifests
BEGIN SELECT RAISE(ABORT, 'rule_manifests is append-only'); END;
CREATE TRIGGER IF NOT EXISTS rule_manifests_no_delete BEFORE DELETE ON rule_manifests
BEGIN SELECT RAISE(ABORT, 'rule_manifests is append-only'); END;
