-- zenith-mail-db: every mail that came in, and what became of it.
-- state: waiting (not judged yet, or the pool did not take it), filed (a row in the pool), known (the pool had it
-- already), kept (not a story: reason says why). next_at: when the cron looks at it again, NULL once it is settled. To have
-- a mail judged again after a change of the rules, set its next_at to a time that has passed, as long as raw is there.
-- raw: one character per byte, with one space for each run of spaces and tabs, cut at about 1.8 MB (cut = 1), because D1 holds
-- 2 MB a row, and at 50,000 when no rule knows the address or the sender. body: its text, links included. title: as filed.
-- title_key: the same as a copy compares titles.
-- mark: a hash that is the same for the same mail only (src/story.js). No two marks share a title_key, else a copy holds one back.
CREATE TABLE mails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at TEXT NOT NULL, rcpt TEXT NOT NULL, envelope_from TEXT NOT NULL,
  size INTEGER, cut INTEGER NOT NULL DEFAULT 0 CHECK (cut IN (0,1)),
  header_from TEXT, subject TEXT, message_id TEXT, list_id TEXT, auth TEXT,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','filed','known','kept')), reason TEXT,
  tries INTEGER NOT NULL DEFAULT 0, next_at TEXT,
  source_key TEXT, pool_url TEXT, title TEXT, published TEXT, title_key TEXT, mark TEXT, body TEXT, raw TEXT);
CREATE INDEX mails_received ON mails (received_at);
CREATE INDEX mails_title ON mails (title_key, mark) WHERE title_key IS NOT NULL;
CREATE INDEX mails_due ON mails (next_at) WHERE next_at IS NOT NULL;
-- What the clean-up still has to empty. Without it, it would read every older row each minute.
CREATE INDEX mails_full ON mails (received_at) WHERE raw IS NOT NULL;
