-- The call transcripts' website: what the shared reader read there, and the desk that counts every request to it.
-- Nothing here says which copy asked, for which period, or when that call was.

-- One row for each public address. read_at: the last request for it. good_at: the last one that got an answer; a failed
-- read keeps the list from before. test: a made-up page, for the test copies only, which may stand beside the real one.
CREATE TABLE transcript_pages (
  url TEXT NOT NULL,
  test INTEGER NOT NULL DEFAULT 0 CHECK (test IN (0,1)),
  kind TEXT NOT NULL CHECK (kind IN ('robots','list','call')),
  read_at TEXT NOT NULL,
  good_at TEXT,
  status TEXT NOT NULL,                    -- of the last request: ok, http_NNN, not_ready, redirect, error, ...
  final_url TEXT,                          -- the address that answered or, with redirect, the one to ask next
  hops INTEGER NOT NULL DEFAULT 0,         -- the redirects followed so far
  calls_json TEXT,                         -- list: the calls it named
  title TEXT, h1 TEXT, call_date TEXT,
  body TEXT, full_chars INTEGER, truncated INTEGER,
  PRIMARY KEY (url, test)
);

-- The requests of the last two hours: when, and for whom of the two readers (owner, or coverage, aux and paste for the
-- copies). ended_at is empty while a request is out. list: a read of a company's list of calls.
CREATE TABLE desk_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  ended_at TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('owner','coverage','aux','paste')),
  list INTEGER NOT NULL DEFAULT 0 CHECK (list IN (0,1))
);

-- One row. stopped: the copies' reading is stopped by hand, as it is from the start (scripts/feed/reader.mjs).
CREATE TABLE desk (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  stopped INTEGER NOT NULL DEFAULT 1 CHECK (stopped IN (0,1)),
  owner_paused_until TEXT, owner_pause_reason TEXT,   -- the main Zenith's own pause, as it last told
  own_paused_until TEXT, own_pause_reason TEXT,       -- after a block the shared reader saw; in the past: when it ended
  step INTEGER, level INTEGER, level_at TEXT,         -- after a block: its step, the requests an hour, and when
  level_by TEXT CHECK (level_by IN ('owner','analysts')),
  look_first INTEGER NOT NULL DEFAULT 0 CHECK (look_first IN (0,1)), -- a pause came: no pasted link before a look went well
  here_at TEXT, serve_from TEXT, waiting_since TEXT,  -- the main Zenith's last check-in and what follows from it
  coverage_mark_at TEXT                               -- the last coverage look that got no slot
);
INSERT INTO desk (id) VALUES (1);
