-- Earnings summaries (switch EARNINGS; off by default). New tables only: nothing existing changes.
-- Sealed (no UPDATE, no DELETE): earnings_event_items, earnings_texts, earnings_claims,
-- earnings_summaries, earnings_actions. Mutable config/state: earnings_state, earnings_watch
-- (rows are disabled, never deleted), earnings_candidates, earnings_events, earnings_fires, earnings_hosts.

CREATE TABLE IF NOT EXISTS earnings_state (
  key   TEXT PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 64),
  value TEXT NOT NULL CHECK (length(value) <= 4000)
);

CREATE TABLE IF NOT EXISTS earnings_watch (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id       TEXT NOT NULL DEFAULT 'u1',
  pipeline          TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  subject           TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 80),
  display_name      TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  ticker            TEXT CHECK (ticker IS NULL OR length(ticker) BETWEEN 1 AND 12),
  cik               TEXT CHECK (cik IS NULL OR (length(cik) = 10 AND cik NOT GLOB '*[^0-9]*')),
  source_keys_json  TEXT NOT NULL CHECK (json_valid(source_keys_json) AND json_type(source_keys_json) = 'array' AND length(source_keys_json) <= 4000),
  aliases_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(aliases_json) AND json_type(aliases_json) = 'array' AND length(aliases_json) <= 2000),
  ir_hosts_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(ir_hosts_json) AND json_type(ir_hosts_json) = 'array' AND json_array_length(ir_hosts_json) <= 8 AND length(ir_hosts_json) <= 1000),
  transcript_source TEXT CHECK (transcript_source IS NULL OR (transcript_source GLOB 'stockanalysis:*' AND length(transcript_source) <= 40)),
  transcript_status TEXT NOT NULL DEFAULT 'unchecked' CHECK (transcript_status IN ('unchecked','ok','not_found','disallowed','error')),
  transcript_checked_at TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  UNIQUE (universe_id, pipeline, subject)
);
CREATE TRIGGER IF NOT EXISTS earnings_watch_no_delete BEFORE DELETE ON earnings_watch
BEGIN SELECT RAISE(ABORT, 'earnings_watch rows are disabled, never deleted'); END;

CREATE TABLE IF NOT EXISTS earnings_candidates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL DEFAULT 'u1',
  watch_id    INTEGER NOT NULL,
  pipeline    TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id     INTEGER NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('release','notice')),
  src         TEXT NOT NULL CHECK (src IN ('sec','ir')),
  form        TEXT CHECK (form IS NULL OR form IN ('8-K','8-K/A','6-K','6-K/A','10-Q','10-Q/A','10-K','10-K/A','20-F','40-F')),
  title       TEXT NOT NULL CHECK (length(title) <= 500),
  url         TEXT NOT NULL CHECK (length(url) <= 2000),
  first_seen  TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending','attached','not_results','gave_up','expired')),
  tries       INTEGER NOT NULL DEFAULT 0 CHECK (tries >= 0),
  next_at     TEXT NOT NULL,
  last_status TEXT CHECK (last_status IS NULL OR length(last_status) <= 60),
  event_id    INTEGER,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (pipeline, item_id, role)
);
CREATE INDEX IF NOT EXISTS earnings_candidates_due ON earnings_candidates(status, next_at);

CREATE TABLE IF NOT EXISTS earnings_events (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id        TEXT NOT NULL DEFAULT 'u1',
  watch_id           INTEGER NOT NULL,
  pipeline           TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  subject            TEXT NOT NULL,
  period_key         TEXT NOT NULL CHECK (length(period_key) BETWEEN 2 AND 16),
  period_label       TEXT CHECK (period_label IS NULL OR length(period_label) <= 80),
  state              TEXT NOT NULL CHECK (state IN ('expected','released','transcript_found','transcript_missing','closed')),
  close_reason       TEXT CHECK (close_reason IS NULL OR length(close_reason) <= 60),
  expected_date      TEXT,
  expected_time      TEXT CHECK (expected_time IS NULL OR length(expected_time) <= 40),
  notice_item_id     INTEGER,
  release_item_id    INTEGER,
  release_kind       TEXT CHECK (release_kind IS NULL OR release_kind IN ('coverage','aux')),
  release_src        TEXT CHECK (release_src IS NULL OR release_src IN ('sec','ir')),
  release_at         TEXT,
  ingested_at        TEXT,
  release_text_at    TEXT,
  call_at            TEXT,
  call_at_source     TEXT CHECK (call_at_source IS NULL OR call_at_source IN ('release','notice','assumed','owner')),
  webcast_url        TEXT CHECK (webcast_url IS NULL OR length(webcast_url) <= 2000),
  poll_next_at       TEXT,
  poll_count         INTEGER NOT NULL DEFAULT 0,
  poll_last_status   TEXT CHECK (poll_last_status IS NULL OR length(poll_last_status) <= 60),
  transcript_candidate_url TEXT CHECK (transcript_candidate_url IS NULL OR length(transcript_candidate_url) <= 2000),
  transcript_seen_at TEXT,
  first_take_at      TEXT,
  full_at            TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (watch_id, period_key)
);
CREATE INDEX IF NOT EXISTS earnings_events_poll ON earnings_events(state, poll_next_at);
CREATE INDEX IF NOT EXISTS earnings_events_release ON earnings_events(release_at);
CREATE INDEX IF NOT EXISTS earnings_events_subject ON earnings_events(pipeline, subject, id);

CREATE TABLE IF NOT EXISTS earnings_event_items (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  pipeline TEXT NOT NULL CHECK (pipeline IN ('coverage','aux')),
  item_id  INTEGER NOT NULL,
  role     TEXT NOT NULL CHECK (role IN ('release','notice')),
  src      TEXT NOT NULL CHECK (src IN ('sec','ir')),
  at       TEXT NOT NULL,
  UNIQUE (pipeline, item_id, role)
);
CREATE INDEX IF NOT EXISTS earnings_event_items_event ON earnings_event_items(event_id);

CREATE TABLE IF NOT EXISTS earnings_texts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL DEFAULT 'u1',
  event_id    INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('release','transcript','remarks','slides_text')),
  trust       TEXT NOT NULL CHECK (trust IN ('issuer','third_party')),
  source      TEXT NOT NULL CHECK (source IN ('doc_store','edgar','ir','stockanalysis','owner_url')),
  pipeline    TEXT CHECK (pipeline IS NULL OR pipeline IN ('coverage','aux')),
  item_id     INTEGER,
  url         TEXT NOT NULL CHECK (length(url) BETWEEN 8 AND 2000),
  title       TEXT CHECK (title IS NULL OR length(title) <= 300),
  fetched_at  TEXT NOT NULL,
  sha256      TEXT NOT NULL CHECK (length(sha256) = 64),
  full_chars  INTEGER NOT NULL CHECK (full_chars >= 0),
  chars       INTEGER NOT NULL CHECK (chars BETWEEN 1 AND 250000),
  bytes       INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 1000000),
  truncated   INTEGER NOT NULL CHECK (truncated IN (0,1)),
  entity_ok   INTEGER NOT NULL CHECK (entity_ok IN (0,1)),
  body        TEXT NOT NULL,
  CHECK (length(CAST(body AS BLOB)) = bytes),
  UNIQUE (event_id, kind, sha256)
);
CREATE INDEX IF NOT EXISTS earnings_texts_event ON earnings_texts(event_id, kind, id);

CREATE TABLE IF NOT EXISTS earnings_claims (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id    INTEGER NOT NULL,
  stage       TEXT NOT NULL CHECK (stage IN ('first_take','full')),
  claim_id    TEXT NOT NULL UNIQUE CHECK (length(claim_id) = 36),
  actor       TEXT NOT NULL CHECK (actor IN ('earnings','admin')),
  at          TEXT NOT NULL,
  lease_until TEXT NOT NULL,
  text_ids_json TEXT NOT NULL CHECK (json_valid(text_ids_json) AND length(text_ids_json) <= 1000)
);
CREATE INDEX IF NOT EXISTS earnings_claims_event ON earnings_claims(event_id, stage, at);

CREATE TABLE IF NOT EXISTS earnings_summaries (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id      TEXT NOT NULL DEFAULT 'u1',
  event_id         INTEGER NOT NULL,
  version          INTEGER NOT NULL CHECK (version >= 1),
  stage            TEXT NOT NULL CHECK (stage IN ('first_take','full')),
  format           TEXT NOT NULL CHECK (format IN ('coverage','aux')),
  claim_id         TEXT NOT NULL CHECK (length(claim_id) = 36),
  submitted_at     TEXT NOT NULL,
  verifier_version TEXT NOT NULL CHECK (length(verifier_version) <= 16),
  summary_sha      TEXT NOT NULL CHECK (length(summary_sha) = 64),
  card_json        TEXT NOT NULL CHECK (json_valid(card_json) AND length(card_json) <= 20000),
  facts_json       TEXT NOT NULL CHECK (json_valid(facts_json) AND length(facts_json) <= 100000),
  verdicts_json    TEXT NOT NULL CHECK (json_valid(verdicts_json) AND length(verdicts_json) <= 100000),
  withheld_json    TEXT NOT NULL CHECK (json_valid(withheld_json) AND length(withheld_json) <= 20000),
  detail_json      TEXT NOT NULL CHECK (json_valid(detail_json) AND length(detail_json) <= 20000),
  flags_json       TEXT NOT NULL CHECK (json_valid(flags_json) AND length(flags_json) <= 4000),
  links_json       TEXT NOT NULL CHECK (json_valid(links_json) AND length(links_json) <= 4500),
  text_ids_json    TEXT NOT NULL CHECK (json_valid(text_ids_json) AND length(text_ids_json) <= 1000),
  submitted_json   TEXT NOT NULL CHECK (json_valid(submitted_json) AND length(submitted_json) <= 200000),
  words            INTEGER NOT NULL CHECK (words >= 0),
  figures_total    INTEGER NOT NULL CHECK (figures_total >= 0),
  figures_withheld INTEGER NOT NULL CHECK (figures_withheld >= 0),
  quotes_total     INTEGER NOT NULL CHECK (quotes_total >= 0),
  quotes_withheld  INTEGER NOT NULL CHECK (quotes_withheld >= 0),
  UNIQUE (event_id, version),
  UNIQUE (claim_id)
);
CREATE INDEX IF NOT EXISTS earnings_summaries_event ON earnings_summaries(event_id, version);
CREATE INDEX IF NOT EXISTS earnings_summaries_at ON earnings_summaries(submitted_at);

CREATE TABLE IF NOT EXISTS earnings_fires (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id    INTEGER NOT NULL,
  stage       TEXT NOT NULL CHECK (stage IN ('first_take','full')),
  gen         INTEGER NOT NULL CHECK (gen >= 1),
  attempt     INTEGER NOT NULL CHECK (attempt IN (1,2)),
  reason      TEXT NOT NULL CHECK (reason IN ('release','transcript','refire','owner_regenerate','owner_url')),
  at          TEXT NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('pending','sent','error','rate_limited','auth','no_secret','bad_url','hour_cap')),
  http_status INTEGER,
  session_id  TEXT CHECK (session_id IS NULL OR length(session_id) <= 80),
  UNIQUE (event_id, stage, gen, attempt)
);
CREATE INDEX IF NOT EXISTS earnings_fires_at ON earnings_fires(at);

CREATE TABLE IF NOT EXISTS earnings_actions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id   INTEGER NOT NULL,
  summary_id INTEGER,
  ref_id     INTEGER,
  action     TEXT NOT NULL CHECK (action IN ('paste_url','paste_result','mark_wrong','regenerate','set_call_time')),
  actor      TEXT NOT NULL CHECK (length(actor) <= 80),
  via        TEXT NOT NULL CHECK (length(via) <= 20),
  at         TEXT NOT NULL,
  url        TEXT CHECK (url IS NULL OR length(url) <= 2000),
  kind       TEXT CHECK (kind IS NULL OR kind IN ('transcript','remarks')),
  value      TEXT CHECK (value IS NULL OR length(value) <= 60),
  note       TEXT CHECK (note IS NULL OR length(note) <= 500),
  request_id TEXT
);
CREATE INDEX IF NOT EXISTS earnings_actions_event ON earnings_actions(event_id, id);

CREATE TABLE IF NOT EXISTS earnings_hosts (
  host           TEXT PRIMARY KEY CHECK (length(host) BETWEEN 3 AND 253),
  robots_status  TEXT CHECK (robots_status IS NULL OR length(robots_status) <= 30),
  robots_text    TEXT CHECK (robots_text IS NULL OR length(robots_text) <= 65536),
  robots_at      TEXT,
  terms_sha      TEXT CHECK (terms_sha IS NULL OR length(terms_sha) = 64),
  terms_at       TEXT,
  terms_changed_at TEXT,
  paused_until   TEXT,
  pause_reason   TEXT CHECK (pause_reason IS NULL OR length(pause_reason) <= 60),
  hour_key       TEXT,
  hour_count     INTEGER NOT NULL DEFAULT 0,
  last_fetch_at  TEXT
);

CREATE TRIGGER IF NOT EXISTS earnings_event_items_no_update BEFORE UPDATE ON earnings_event_items
BEGIN SELECT RAISE(ABORT, 'earnings_event_items is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_event_items_no_delete BEFORE DELETE ON earnings_event_items
BEGIN SELECT RAISE(ABORT, 'earnings_event_items is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_texts_no_update BEFORE UPDATE ON earnings_texts
BEGIN SELECT RAISE(ABORT, 'earnings_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_texts_no_delete BEFORE DELETE ON earnings_texts
BEGIN SELECT RAISE(ABORT, 'earnings_texts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_claims_no_update BEFORE UPDATE ON earnings_claims
BEGIN SELECT RAISE(ABORT, 'earnings_claims is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_claims_no_delete BEFORE DELETE ON earnings_claims
BEGIN SELECT RAISE(ABORT, 'earnings_claims is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_summaries_no_update BEFORE UPDATE ON earnings_summaries
BEGIN SELECT RAISE(ABORT, 'earnings_summaries is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_summaries_no_delete BEFORE DELETE ON earnings_summaries
BEGIN SELECT RAISE(ABORT, 'earnings_summaries is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_actions_no_update BEFORE UPDATE ON earnings_actions
BEGIN SELECT RAISE(ABORT, 'earnings_actions is append-only'); END;
CREATE TRIGGER IF NOT EXISTS earnings_actions_no_delete BEFORE DELETE ON earnings_actions
BEGIN SELECT RAISE(ABORT, 'earnings_actions is append-only'); END;
