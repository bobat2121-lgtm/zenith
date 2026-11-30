-- Standing recall check, once a week. Per analyst universe (it reads covered names).
-- recall_filings: each SEC filing of a covered company's CIK in the EDGAR daily index of a checked week, and
-- whether zenith stored it (with the lag), only news-monitor collected it, or neither did. One row per
-- (accession, CIK): a filing listed under two covered CIKs is two rows. Codes, ids and dates only.
CREATE TABLE IF NOT EXISTS recall_filings (
  universe_id TEXT NOT NULL,
  accession   TEXT NOT NULL CHECK (length(accession) = 18 AND accession NOT GLOB '*[^0-9]*'),
  cik         INTEGER NOT NULL,
  ticker      TEXT NOT NULL CHECK (length(ticker) BETWEEN 1 AND 10),
  form        TEXT NOT NULL CHECK (length(form) BETWEEN 1 AND 20),
  family      TEXT NOT NULL CHECK (family IN ('current','periodic','offering','insider','ownership','proxy','other')),
  filed       TEXT NOT NULL CHECK (length(filed) = 10),
  status      TEXT NOT NULL CHECK (status IN ('stored','collected_only','missed')),
  item_id     INTEGER,
  lag_days    REAL,
  week        TEXT NOT NULL CHECK (length(week) = 10),
  checked_at  TEXT NOT NULL,
  PRIMARY KEY (universe_id, accession, cik)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS recall_filings_week ON recall_filings (universe_id, week, status);
-- recall_samples: a deterministic sample of a week's skipped rows by source class and pipeline, and what
-- became of each row (still skipped, waiting, or graded with its score). Ids and codes only, no row text.
CREATE TABLE IF NOT EXISTS recall_samples (
  universe_id   TEXT NOT NULL,
  week          TEXT NOT NULL CHECK (length(week) = 10),
  pipeline      TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id       INTEGER NOT NULL,
  class         TEXT NOT NULL CHECK (class IN ('record','wire','issuer','press')),
  skip_reason   TEXT CHECK (skip_reason IS NULL OR length(skip_reason) <= 40),
  triage        INTEGER,
  picked_at     TEXT NOT NULL,
  outcome       TEXT CHECK (outcome IS NULL OR outcome IN ('still_skipped','waiting','graded')),
  outcome_score INTEGER,
  outcome_at    TEXT,
  PRIMARY KEY (universe_id, week, pipeline, item_id)
) WITHOUT ROWID;
