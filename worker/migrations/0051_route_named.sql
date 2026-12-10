-- ROUTE_NAMED (worker/src/own-names.js, ingest.js nameGate): the covered tickers a counterparty row names, and how.
-- Additive only. Both stay NULL while the switch is off, so every existing read gives the same rows.
--   named:     comma list of the covered tickers the title or feed lead names ('' = tested, none named; NULL = not tested)
--   named_via: 'title' (the ingest gate) | 'aux:<aux_grades.id>' (promoted by an auxiliary grade) | 'owner:moved' (moved by id)
ALTER TABLE items ADD COLUMN named TEXT;
ALTER TABLE items ADD COLUMN named_via TEXT;
CREATE INDEX IF NOT EXISTS idx_items_not_named ON items(nm_first_seen) WHERE state = 'skipped' AND skip_reason = 'not_named';
