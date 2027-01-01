-- What may be filed of the mails to one address, one row an address: src/rules.js has the form of rule (JSON). Written by
-- scripts/copy/mail-lists.mjs from the private register, never by hand. An address without a row: its mails are kept.
CREATE TABLE rules (address TEXT PRIMARY KEY, rule TEXT NOT NULL, updated_at TEXT NOT NULL) WITHOUT ROWID;
-- 1: the operator looked at this kept mail and lets it pass (mail-lists.mjs --file): judged again, its name, its form and the words of a
-- sign-up no longer hold it, and its sender still does.
ALTER TABLE mails ADD COLUMN released INTEGER NOT NULL DEFAULT 0 CHECK (released IN (0,1));
