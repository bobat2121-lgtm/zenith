-- 0062: sending an article with a grade and reasons. Additive only: new nullable columns on ask_requests, their indexes
-- and four new tables. Code that does not know them runs unchanged, and no CHECK list changes: an added article stays
-- kind 'miss'.

ALTER TABLE ask_requests ADD COLUMN grade_why TEXT;                 -- why that grade; why (0061) is why news like this is wanted
ALTER TABLE ask_requests ADD COLUMN keep_finding INTEGER NOT NULL DEFAULT 0 CHECK (keep_finding IN (0,1));
ALTER TABLE ask_requests ADD COLUMN words_read INTEGER;             -- how many words were read
ALTER TABLE ask_requests ADD COLUMN text_origin TEXT CHECK (text_origin IN ('page','pasted','pdf','headline'));
ALTER TABLE ask_requests ADD COLUMN send_key TEXT;                  -- one form sent once is one request; NULL on a request that is only a question
-- reading: saved, not read to the end yet. needs_text: waiting for a headline or a text from the analyst. NULL reads as ok.
ALTER TABLE ask_requests ADD COLUMN read_state TEXT CHECK (read_state IN ('reading','ok','needs_text'));
ALTER TABLE ask_requests ADD COLUMN read_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ask_requests ADD COLUMN filed_at TEXT;                  -- when the analyst's grade was filed, and the label row it became
ALTER TABLE ask_requests ADD COLUMN label_id INTEGER;
ALTER TABLE ask_requests ADD COLUMN cancelled_at TEXT;
ALTER TABLE ask_requests ADD COLUMN brought_json TEXT;              -- what it changed on an article that was there before, and what stood there: "Not the same article" puts it back
CREATE UNIQUE INDEX ask_requests_send ON ask_requests(send_key) WHERE send_key IS NOT NULL;
-- What a tick looks at: reads that stopped, and sent articles that no list holds yet. Both are empty most of the time.
CREATE INDEX ask_requests_reading ON ask_requests(updated_at) WHERE read_state = 'reading';
CREATE INDEX ask_requests_loose ON ask_requests(id) WHERE read_state = 'ok' AND item_id IS NULL AND cancelled_at IS NULL;
-- Grades that are not filed yet, or are kept as examples.
CREATE INDEX ask_requests_unfiled ON ask_requests(pipeline, item_id) WHERE want_score IS NOT NULL AND label_id IS NULL AND cancelled_at IS NULL;
-- Every request about one article.
CREATE INDEX ask_requests_item ON ask_requests(pipeline, item_id) WHERE item_id IS NOT NULL;
-- The articles that a request turned out not to be about: nearly always none.
CREATE INDEX ask_events_not_same ON ask_events(event) WHERE event = 'not_same';

-- The article's text, sent or read: at most 60,000 characters, cut says whether there was more. sha256 is of the whole text.
-- A sha256 that starts with ~ marks a PDF that is being read (what follows is the text there was before): the file itself is
-- not stored, so a read that dies there asks for the text.
CREATE TABLE ask_texts (
  request_id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  cut INTEGER NOT NULL DEFAULT 0 CHECK (cut IN (0,1))
);

-- The search for more news like one article: one row per request that asked for it, one open row per article.
CREATE TABLE ask_extend (
  request_id INTEGER PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('finding','ready','leased','applying','live','nothing','waiting','low','undone')),
  answer_json TEXT,
  done_json TEXT,             -- each change made, with the value before it
  lease_run TEXT,
  lease_until TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  pick_no INTEGER,
  next_at TEXT,
  made_at TEXT NOT NULL,
  say_after TEXT
);
CREATE INDEX ask_extend_state ON ask_extend(state);

-- Lasting rules suggested from one request. Never deleted; withdrawn: a draft whose direction no longer holds.
CREATE TABLE kept_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  topic TEXT NOT NULL CHECK (length(topic) <= 80),
  direction TEXT NOT NULL CHECK (direction IN ('raise','lower')),
  text TEXT NOT NULL,         -- written by code
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','on','off','withdrawn')),
  drafted_at TEXT NOT NULL,
  kept_at TEXT,
  off_at TEXT
);
CREATE INDEX kept_rules_request ON kept_rules(request_id);

-- Which grading run read which rules.
CREATE TABLE rule_reads (
  run_id TEXT PRIMARY KEY,
  rules_sha TEXT NOT NULL,
  at TEXT NOT NULL
);
