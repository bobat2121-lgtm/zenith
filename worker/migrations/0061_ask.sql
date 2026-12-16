-- 0061: the Ask tab. Additive only: two new tables with their seal and indexes, one new nullable column on
-- aux_items and its index. Code that does not know them runs unchanged.

-- One row per thing the analyst asked: a pasted link or headline (find), an article to add (miss), a grade to run
-- again (grade), or a request kept for review (source, list, question). kind is the furthest step the paste reached.
-- item_id is the row it answers with, in items (pipeline 'coverage') or aux_items ('aux').
CREATE TABLE ask_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL DEFAULT 'u1',
  kind TEXT NOT NULL CHECK (kind IN ('find','grade','miss','question','source','list')),
  input TEXT NOT NULL,
  url TEXT,
  url_key TEXT,           -- u: + the first 16 hex of the cleaned address's SHA-256, the form aux_items.url_key uses
  title TEXT,
  ticker TEXT,
  entity TEXT,
  why TEXT,
  want_score INTEGER CHECK (want_score BETWEEN 0 AND 100),
  state TEXT NOT NULL CHECK (state IN ('answered','queued','working','done','stuck')),
  outcome TEXT CHECK (outcome IN ('not_collected','filtered','waiting','graded','added','adjusted','failed')),
  pipeline TEXT CHECK (pipeline IN ('coverage','aux')),
  item_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- The requests an ingest tick looks at: empty when nothing is waiting for a grade.
CREATE INDEX ask_requests_open ON ask_requests(state) WHERE state = 'queued' AND item_id IS NOT NULL;
-- An address asked about before.
CREATE INDEX ask_requests_url ON ask_requests(url_key) WHERE url_key IS NOT NULL;

-- What happened to each request, in order. Sealed: rows are only ever added. detail_json holds ids and outcomes,
-- never the pasted text.
CREATE TABLE ask_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  event TEXT NOT NULL,
  detail_json TEXT
);
CREATE INDEX ask_events_request ON ask_events(request_id);
CREATE TRIGGER ask_events_no_update BEFORE UPDATE ON ask_events BEGIN SELECT RAISE(ABORT, 'ask_events rows are permanent'); END;
CREATE TRIGGER ask_events_no_delete BEFORE DELETE ON ask_events BEGIN SELECT RAISE(ABORT, 'ask_events rows are permanent'); END;

-- Where an added Auxiliary row sits in the list: its own nm_rowid is negative, so it borrows the highest one stored
-- when it was added. NULL on every collected row, which keeps its place.
ALTER TABLE aux_items ADD COLUMN order_rowid INTEGER;
CREATE INDEX aux_items_order ON aux_items (COALESCE(order_rowid, nm_rowid) DESC);
