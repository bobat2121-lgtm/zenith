-- 0030: the grade ledger (seal and record). Additive only: triggers and new tables.
-- No existing row is written or rewritten. No Worker code needs this file to be applied
-- (worker/src/ledger.js writes fail-open), and nothing here reads an object of 0025-0029.
-- Public repo: schema only. No grade, label, count, name or id is seeded here.

-- Part 1: the seal. Grades and labels are append-only; an item row is never deleted.
-- Same form as audit_log's triggers (0017). INSERT stays free; items and aux_items stay updatable.
CREATE TRIGGER IF NOT EXISTS grades_no_update BEFORE UPDATE ON grades
BEGIN SELECT RAISE(ABORT, 'grades is append-only'); END;
CREATE TRIGGER IF NOT EXISTS grades_no_delete BEFORE DELETE ON grades
BEGIN SELECT RAISE(ABORT, 'grades is append-only'); END;
CREATE TRIGGER IF NOT EXISTS aux_grades_no_update BEFORE UPDATE ON aux_grades
BEGIN SELECT RAISE(ABORT, 'aux_grades is append-only'); END;
CREATE TRIGGER IF NOT EXISTS aux_grades_no_delete BEFORE DELETE ON aux_grades
BEGIN SELECT RAISE(ABORT, 'aux_grades is append-only'); END;
CREATE TRIGGER IF NOT EXISTS feedback_no_update BEFORE UPDATE ON feedback
BEGIN SELECT RAISE(ABORT, 'feedback is append-only'); END;
CREATE TRIGGER IF NOT EXISTS feedback_no_delete BEFORE DELETE ON feedback
BEGIN SELECT RAISE(ABORT, 'feedback is append-only'); END;
CREATE TRIGGER IF NOT EXISTS aux_feedback_no_update BEFORE UPDATE ON aux_feedback
BEGIN SELECT RAISE(ABORT, 'aux_feedback is append-only'); END;
CREATE TRIGGER IF NOT EXISTS aux_feedback_no_delete BEFORE DELETE ON aux_feedback
BEGIN SELECT RAISE(ABORT, 'aux_feedback is append-only'); END;
CREATE TRIGGER IF NOT EXISTS items_no_delete BEFORE DELETE ON items
BEGIN SELECT RAISE(ABORT, 'items rows are never deleted'); END;
CREATE TRIGGER IF NOT EXISTS aux_items_no_delete BEFORE DELETE ON aux_items
BEGIN SELECT RAISE(ABORT, 'aux_items rows are never deleted'); END;

-- Part 2: the record.
-- Text stored once per distinct content (sha256 of the UTF-8 text): a text a claim served
-- (kind 'input') or one scope of the bundled rubric (kind 'rule'). A shared fact: no universe.
CREATE TABLE IF NOT EXISTS ledger_texts (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  sha      TEXT NOT NULL UNIQUE CHECK (length(sha) = 64),
  kind     TEXT NOT NULL CHECK (kind IN ('input','rule')),
  chars    INTEGER NOT NULL,
  body     TEXT NOT NULL,
  first_at TEXT NOT NULL
);

-- Which text each scope of one analyst's rubric version is.
-- scope: core | peers | match | aux | sheet:<TICKER>. One analyst's rule set: universe_id, no default.
CREATE TABLE IF NOT EXISTS rule_manifests (
  universe_id TEXT NOT NULL,
  version     TEXT NOT NULL,
  scope       TEXT NOT NULL,
  sha         TEXT NOT NULL,
  chars       INTEGER NOT NULL,
  first_at    TEXT NOT NULL,
  PRIMARY KEY (universe_id, version, scope)
) WITHOUT ROWID;

-- What the grader was given for one item. kind 'claim': one row per item of one claim response,
-- written when the claim is served (tier 'served'). kind 'probable': the text as it stood when the
-- backfill ran, for a grade made before this table existed (a lower trust tier; for_grade_id set).
-- meta_json is the served item with each long text replaced by {"$text": "<sha>"} (ledger_texts).
CREATE TABLE IF NOT EXISTS claim_inputs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id    TEXT NOT NULL,
  pipeline       TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  kind           TEXT NOT NULL CHECK (kind IN ('claim','probable')),
  tier           TEXT NOT NULL CHECK (tier IN ('served','probable_title','probable_unchanged','probable_feed','changed_after')),
  item_id        INTEGER NOT NULL,
  subject        TEXT,
  claim_id       TEXT,
  run_id         TEXT,
  for_grade_id   INTEGER,
  at             TEXT NOT NULL,
  payload_sha    TEXT,
  payload_chars  INTEGER NOT NULL DEFAULT 0,
  meta_json      TEXT NOT NULL CHECK (json_valid(meta_json)),
  text_sha       TEXT,
  text_chars     INTEGER NOT NULL DEFAULT 0,
  excerpt_status TEXT,
  text_cap       INTEGER,
  server_version TEXT,
  CHECK ((kind = 'claim') = (tier = 'served')),
  CHECK (kind != 'claim' OR (claim_id IS NOT NULL AND payload_sha IS NOT NULL AND for_grade_id IS NULL)),
  CHECK (kind != 'probable' OR (for_grade_id IS NOT NULL AND claim_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS claim_inputs_claim ON claim_inputs(pipeline, claim_id, item_id) WHERE kind = 'claim';
CREATE UNIQUE INDEX IF NOT EXISTS claim_inputs_probable ON claim_inputs(pipeline, for_grade_id) WHERE kind = 'probable';
CREATE INDEX IF NOT EXISTS claim_inputs_item ON claim_inputs(pipeline, item_id, id);
CREATE INDEX IF NOT EXISTS claim_inputs_run ON claim_inputs(run_id) WHERE run_id IS NOT NULL;

-- One row per stored grade: the input it is tied to and the versions the server vouches for.
-- tie: claim (the stamp of the claim it was submitted under), run (an earlier claim of the same run),
-- late (found by the daily check), probable (backfill), none (no stamp exists).
CREATE TABLE IF NOT EXISTS grade_stamps (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline         TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  grade_id         INTEGER NOT NULL,
  universe_id      TEXT NOT NULL,
  item_id          INTEGER NOT NULL,
  ticker           TEXT,
  input_id         INTEGER,
  tie              TEXT NOT NULL CHECK (tie IN ('claim','run','late','probable','none')),
  via              TEXT NOT NULL CHECK (via IN ('grader','admin','backfill','reconcile')),
  run_id           TEXT,
  claim_id         TEXT,
  asserted_version TEXT,
  server_version   TEXT,
  version_match    INTEGER CHECK (version_match IS NULL OR version_match IN (0, 1)),
  model            TEXT,
  headline         TEXT,
  headline_tag     TEXT,
  recent_read_id   INTEGER,
  labels_read_id   INTEGER,
  raw_chars        INTEGER,
  raw_why_chars    INTEGER,
  at               TEXT NOT NULL,
  UNIQUE (pipeline, grade_id),
  CHECK ((tie = 'none') = (input_id IS NULL))
);
CREATE INDEX IF NOT EXISTS grade_stamps_item ON grade_stamps(pipeline, item_id, grade_id);
CREATE INDEX IF NOT EXISTS grade_stamps_input ON grade_stamps(input_id) WHERE input_id IS NOT NULL;

-- A grade stopped being the one shown. superseded: a newer grade exists for the same item (and
-- ticker); by_grade_id is that grade. retracted: a cross-ticker grade the item's newer primary run
-- left out; by_grade_id is that primary grade. The grade row itself is never touched.
CREATE TABLE IF NOT EXISTS grade_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  kind        TEXT NOT NULL CHECK (kind IN ('superseded','retracted')),
  item_id     INTEGER NOT NULL,
  ticker      TEXT,
  grade_id    INTEGER NOT NULL,
  by_grade_id INTEGER,
  run_id      TEXT,
  source      TEXT NOT NULL CHECK (source IN ('submit','reconcile','backfill')),
  at          TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS grade_events_once ON grade_events(pipeline, grade_id, kind);
CREATE INDEX IF NOT EXISTS grade_events_by ON grade_events(pipeline, by_grade_id);
CREATE INDEX IF NOT EXISTS grade_events_item ON grade_events(pipeline, item_id, id);

-- Every grade submission the server did not store, with the reason the grader was given.
-- outcome: rejected (one grade), request_rejected (the whole request), exception (the store failed).
CREATE TABLE IF NOT EXISTS grade_submissions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id      TEXT NOT NULL,
  pipeline         TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  at               TEXT NOT NULL,
  outcome          TEXT NOT NULL CHECK (outcome IN ('rejected','request_rejected','exception')),
  via              TEXT NOT NULL,
  run_id           TEXT,
  claim_id         TEXT,
  item_ref         TEXT,
  item_id          INTEGER,
  error            TEXT NOT NULL,
  raw_json         TEXT,
  raw_chars        INTEGER NOT NULL DEFAULT 0,
  raw_sha          TEXT,
  asserted_version TEXT,
  model            TEXT
);
CREATE INDEX IF NOT EXISTS grade_submissions_item ON grade_submissions(pipeline, item_id, id);
CREATE INDEX IF NOT EXISTS grade_submissions_at ON grade_submissions(at);

-- The six evidence tables above (and grader_reads below) are written insert-only by ledger.js.
-- Their own no-update / no-delete triggers come in a later file, once the writers have run clean.

-- Facts about one grading run, per pipeline: counters the claim and submit paths add to.
CREATE TABLE IF NOT EXISTS run_facts (
  universe_id      TEXT NOT NULL,
  run_id           TEXT NOT NULL,
  pipeline         TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  first_at         TEXT NOT NULL,
  last_at          TEXT NOT NULL,
  claims           INTEGER NOT NULL DEFAULT 0,
  empty_claims     INTEGER NOT NULL DEFAULT 0,
  items            INTEGER NOT NULL DEFAULT 0,
  trimmed          INTEGER NOT NULL DEFAULT 0,
  chars_items      INTEGER NOT NULL DEFAULT 0,
  chars_text       INTEGER NOT NULL DEFAULT 0,
  submits          INTEGER NOT NULL DEFAULT 0,
  accepted         INTEGER NOT NULL DEFAULT 0,
  rejected         INTEGER NOT NULL DEFAULT 0,
  already          INTEGER NOT NULL DEFAULT 0,
  model            TEXT,
  asserted_version TEXT,
  server_version   TEXT,
  PRIMARY KEY (universe_id, run_id, pipeline)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS run_facts_first ON run_facts(first_at);

-- One row per read of a grader input route: what was returned, as a hash, a size and the row ids.
-- route: recent | labels | aux_recent | aux_labels | rubric.
-- key: the ticker, the entity filter, or the rubric part (core | peers | aux | <TICKER>).
CREATE TABLE IF NOT EXISTS grader_reads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL,
  at          TEXT NOT NULL,
  route       TEXT NOT NULL CHECK (route IN ('recent','labels','aux_recent','aux_labels','rubric')),
  key         TEXT NOT NULL DEFAULT '',
  via         TEXT NOT NULL,
  status      INTEGER NOT NULL,
  query       TEXT,
  body_sha    TEXT,
  chars       INTEGER NOT NULL DEFAULT 0,
  n_rows      INTEGER,
  ids_json    TEXT CHECK (ids_json IS NULL OR json_valid(ids_json))
);
CREATE INDEX IF NOT EXISTS grader_reads_route ON grader_reads(route, key, at);
CREATE INDEX IF NOT EXISTS grader_reads_at ON grader_reads(at);

-- The daily reconciliation: one row per check per UTC day. A re-run of a day rewrites its rows.
CREATE TABLE IF NOT EXISTS ledger_checks (
  universe_id TEXT NOT NULL,
  day         TEXT NOT NULL,
  check_id    TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('ok','warn','red','error')),
  value       INTEGER,
  expect      INTEGER,
  detail_json TEXT CHECK (detail_json IS NULL OR json_valid(detail_json)),
  ran_at      TEXT NOT NULL,
  ms          INTEGER,
  PRIMARY KEY (universe_id, day, check_id)
) WITHOUT ROWID;
