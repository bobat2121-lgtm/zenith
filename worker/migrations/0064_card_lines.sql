-- 0064: the line under a card's headline, written by the lines pass of the grader (worker/src/card-lines.js). Additive
-- only: one new table. No column of an items or grades table changes, and code that does not know the table runs
-- unchanged. It stays empty while the setting CARD_LINES is off.

-- One row per card: coverage an item and a ticker, auxiliary an item (ticker ''). headline is the headline the line was
-- written under: a card whose headline is another one now shows no line from here and is due again.
--   claimed   given to a run until claimed_until; printed_json holds the sources it was given, for the check on submit
--   line      line is accepted. printed_json is emptied here and in every state below
--   nothing   the writer found nothing more in the text
--   no_text   there was no text on file
--   refused   the check refused the line twice: the card keeps the grade's why
CREATE TABLE card_lines (
  kind TEXT NOT NULL CHECK (kind IN ('coverage','aux')),
  item_id INTEGER NOT NULL,
  ticker TEXT NOT NULL,
  headline TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('claimed','line','nothing','no_text','refused')),
  line TEXT CHECK (line IS NULL OR length(line) BETWEEN 1 AND 200),
  watch TEXT CHECK (watch IS NULL OR length(watch) BETWEEN 1 AND 70),
  source TEXT CHECK (source IS NULL OR source IN ('text','text_sheet','story','story_sheet','sheet','dates')),
  tries INTEGER NOT NULL DEFAULT 0,  -- refusals under this claim
  claim_id TEXT NOT NULL,
  claimed_until TEXT NOT NULL,
  printed_json TEXT,
  written_at TEXT,
  PRIMARY KEY (kind, item_id, ticker),
  CHECK ((state = 'line') = (line IS NOT NULL)),
  CHECK ((state = 'line') = (source IS NOT NULL)),
  CHECK ((state = 'claimed') = (written_at IS NULL)),
  CHECK ((kind = 'aux') = (ticker = ''))
);
CREATE INDEX card_lines_claim ON card_lines(claim_id);
CREATE INDEX card_lines_state ON card_lines(state, written_at);
