// Earnings summaries: SQL and row builders of the earnings tables (switch EARNINGS; earnings-tick.js,
// earnings-admin.js). Earnings code writes only earnings_* tables; transcripts and release texts live in
// earnings_texts, never in doc_texts. Cursors live in earnings_state (never in meta, which GET /v1/stats reads).
import { foldText } from "./quote-match.js";

// earnings_state keys.
export const CURSOR_COV = "cursor_cov";   // last items.id scanned
export const CURSOR_AUX = "cursor_aux";   // last aux_items.id scanned
export const TERMS_NEXT_AT = "terms_next_at";
export const SEED_NOTE = "seed_note";
export const SA_FAIL_STREAK = "sa_fail_streak"; // Stock Analysis 5xx/timeouts in a row (a pause at FAIL_STREAK)
// earnings-net.js keeps two keys a capped host: "lease:<host>" (the tick asking it now) and "backoff:<host>" (its block
// step and hourly level). reader-desk.js keeps "desk", reader-feed.js (private copies) "reader" and "paste_at:<paste id>".

// One read gives the cursors and, for a first run, where they start (no backfill of old rows). sa_pause: the pause of the
// transcript site ("<until> <reason>"), so a tick that asked it nothing still knows it.
export const STATE_READ_SQL = `SELECT key, value FROM earnings_state WHERE key IN ('cursor_cov','cursor_aux','terms_next_at','sa_fail_streak','desk','reader') UNION ALL
  SELECT 'sa_pause', paused_until || ' ' || COALESCE(pause_reason, '') FROM earnings_hosts WHERE host = 'stockanalysis.com' UNION ALL SELECT 'max_cov', CAST(MAX(id) AS TEXT) FROM items UNION ALL SELECT 'max_aux', CAST(MAX(id) AS TEXT) FROM aux_items`;
export const STATE_GET_SQL = "SELECT value FROM earnings_state WHERE key = ?1";
export const STATE_PUT_SQL = "INSERT INTO earnings_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value";

// Every watch row (disabled ones too: a pending candidate of a disabled watch is closed, not processed).
export const WATCH_READ_SQL = `SELECT id, universe_id, pipeline, subject, display_name, ticker, cik, source_keys_json, aliases_json, ir_hosts_json,
  transcript_source, transcript_status, transcript_checked_at, enabled FROM earnings_watch ORDER BY id`;

export const SCAN_LIMIT = 200;
export const SCAN_COV_SQL = `SELECT id, source_key, ticker, url, title, published, nm_first_seen, ingested_at, story_of, excerpt, skip_reason
  FROM items WHERE id > ? ORDER BY id LIMIT ${SCAN_LIMIT}`;
export const SCAN_AUX_SQL = `SELECT id, source_key, entity_key, url, title, published, nm_first_seen, ingested_at, story_of, excerpt, skip_reason
  FROM aux_items WHERE id > ? ORDER BY id LIMIT ${SCAN_LIMIT}`;

// ?1 universe ?2 watch ?3 pipeline ?4 item ?5 role ?6 src ?7 form ?8 title ?9 url ?10 first_seen ?11 ingested_at
// ?12 status ?13 next_at ?14 last_status ?15 event (period key of the watch's event, or NULL) ?16 now
export const CANDIDATE_INSERT_SQL = `INSERT INTO earnings_candidates (universe_id, watch_id, pipeline, item_id, role, src, form, title, url, first_seen,
  ingested_at, status, tries, next_at, last_status, event_id, created_at, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, ?13, ?14,
    (SELECT id FROM earnings_events WHERE watch_id = ?2 AND period_key = ?15), ?16, ?16)
  ON CONFLICT (pipeline, item_id, role) DO NOTHING`;

// A notice: the expected event. An existing event changes only while it is still expected; an owner-set
// call time is kept. ?1 universe ?2 watch ?3 pipeline ?4 subject ?5 period_key ?6 period_label ?7 expected_date
// ?8 expected_time ?9 notice item ?10 call_at ?11 call_at_source ?12 now
export const NOTICE_EVENT_SQL = `INSERT INTO earnings_events (universe_id, watch_id, pipeline, subject, period_key, period_label, state, expected_date,
  expected_time, notice_item_id, call_at, call_at_source, created_at, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'expected', ?7, ?8, ?9, ?10, ?11, ?12, ?12)
  ON CONFLICT (watch_id, period_key) DO UPDATE SET expected_date = excluded.expected_date, expected_time = excluded.expected_time,
    notice_item_id = excluded.notice_item_id, period_label = COALESCE(earnings_events.period_label, excluded.period_label),
    call_at = CASE WHEN earnings_events.call_at_source = 'owner' OR excluded.call_at IS NULL THEN earnings_events.call_at ELSE excluded.call_at END,
    call_at_source = CASE WHEN earnings_events.call_at_source = 'owner' OR excluded.call_at IS NULL THEN earnings_events.call_at_source ELSE excluded.call_at_source END,
    updated_at = excluded.updated_at
  WHERE earnings_events.state = 'expected'`;

// ?1 watch ?2 period_key ?3 pipeline ?4 item ?5 role ?6 src ?7 at
export const EVENT_ITEM_SQL = `INSERT INTO earnings_event_items (event_id, pipeline, item_id, role, src, at)
  VALUES ((SELECT id FROM earnings_events WHERE watch_id = ?1 AND period_key = ?2), ?3, ?4, ?5, ?6, ?7)
  ON CONFLICT (pipeline, item_id, role) DO NOTHING`;

// Due release candidates, oldest next_at first, with the item's story key (the canonical copy's id).
export const RELEASE_PER_TICK = 3;
export const DUE_CANDIDATES_SQL = `SELECT c.id, c.universe_id, c.watch_id, c.pipeline, c.item_id, c.role, c.src, c.form, c.title, c.url, c.first_seen,
  c.ingested_at, c.tries, c.last_status, COALESCE(i.story_of, a.story_of) AS story_of, COALESCE(i.source_key, a.source_key) AS source_key
  FROM earnings_candidates c
  LEFT JOIN items i ON c.pipeline = 'coverage' AND i.id = c.item_id
  LEFT JOIN aux_items a ON c.pipeline = 'aux' AND a.id = c.item_id
  WHERE c.status = 'pending' AND c.role = 'release' AND c.next_at <= ? ORDER BY c.next_at, c.id LIMIT ${RELEASE_PER_TICK}`;

// The watch's recent events (newest first); story = linked to the item's canonical copy. ?1 watch ?2 pipeline ?3 story item
export const WATCH_EVENTS_SQL = `SELECT e.id, e.period_key, e.period_label, e.state, e.expected_date, e.release_at, e.call_at, e.call_at_source,
  EXISTS (SELECT 1 FROM earnings_event_items ei WHERE ei.event_id = e.id AND ei.pipeline = ?2 AND ei.item_id = ?3) AS story
  FROM earnings_events e WHERE e.watch_id = ?1 ORDER BY e.id DESC LIMIT 50`;

// The doc store's newest row of the item (copied when untruncated; the stage never waits for it).
export const DOC_TEXT_SQL = "SELECT id, body, truncated, source_kind, fetched_at, parts_json FROM doc_texts WHERE pipeline = ? AND item_id = ? ORDER BY id DESC LIMIT 1";

// A release copy whose text is in hand: create the event when new (state released), then fill the release
// fields on its first release only. ?1 universe ?2 watch ?3 pipeline ?4 subject ?5 period_key ?6 now
export const EVENT_CREATE_SQL = `INSERT INTO earnings_events (universe_id, watch_id, pipeline, subject, period_key, state, created_at, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, 'released', ?6, ?6) ON CONFLICT (watch_id, period_key) DO NOTHING`;
// ?1 watch ?2 period_key ?3 state ?4 release item ?5 kind ?6 src ?7 release_at ?8 ingested_at ?9 period_label ?10 call_at
// ?11 call_at_source ?12 webcast_url ?13 poll_next_at ?14 transcript_seen_at ?15 now
export const EVENT_RELEASE_SQL = `UPDATE earnings_events SET state = ?3, close_reason = NULL, release_item_id = ?4, release_kind = ?5, release_src = ?6,
  release_at = ?7, ingested_at = ?8, period_label = COALESCE(period_label, ?9), call_at = ?10, call_at_source = ?11,
  webcast_url = COALESCE(?12, webcast_url), poll_next_at = ?13, transcript_seen_at = COALESCE(transcript_seen_at, ?14),
  release_text_at = COALESCE(release_text_at, ?15), updated_at = ?15
  WHERE watch_id = ?1 AND period_key = ?2 AND release_at IS NULL`;
// A later copy: its text only; with full-source text (fullSourceText, which needs entity_ok 1) a released event moves to
// transcript_found.
// ?1 watch ?2 period_key ?3 full (0/1) ?4 now
export const EVENT_LATER_COPY_SQL = `UPDATE earnings_events SET release_text_at = COALESCE(release_text_at, ?4),
  state = CASE WHEN ?3 = 1 AND state IN ('released','transcript_missing') THEN 'transcript_found' ELSE state END,
  transcript_seen_at = CASE WHEN ?3 = 1 AND state IN ('released','transcript_missing') THEN COALESCE(transcript_seen_at, ?4) ELSE transcript_seen_at END,
  poll_next_at = CASE WHEN ?3 = 1 AND state IN ('released','transcript_missing') THEN NULL ELSE poll_next_at END,
  updated_at = ?4
  WHERE watch_id = ?1 AND period_key = ?2`;

// ?1 universe ?2 watch ?3 period_key ?4 kind ?5 trust ?6 source ?7 pipeline ?8 item ?9 url ?10 title ?11 fetched_at
// ?12 sha256 ?13 full_chars ?14 chars ?15 bytes ?16 truncated ?17 entity_ok ?18 body
export const TEXT_INSERT_SQL = `INSERT INTO earnings_texts (universe_id, event_id, kind, trust, source, pipeline, item_id, url, title, fetched_at, sha256,
  full_chars, chars, bytes, truncated, entity_ok, body)
  VALUES (?1, (SELECT id FROM earnings_events WHERE watch_id = ?2 AND period_key = ?3), ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
  ON CONFLICT (event_id, kind, sha256) DO NOTHING`;

// ?1 candidate ?2 watch ?3 period_key ?4 last_status ?5 now
export const CANDIDATE_ATTACH_SQL = `UPDATE earnings_candidates SET status = 'attached', event_id = (SELECT id FROM earnings_events WHERE watch_id = ?2 AND period_key = ?3),
  last_status = ?4, updated_at = ?5 WHERE id = ?1`;
// ?1 candidate ?2 status ?3 tries ?4 next_at ?5 last_status ?6 now
export const CANDIDATE_SET_SQL = "UPDATE earnings_candidates SET status = ?2, tries = ?3, next_at = ?4, last_status = ?5, updated_at = ?6 WHERE id = ?1";

// Housekeeping: notices with no release, releases with no transcript in 48 h, candidates left pending 48 h (and
// HOUSE_UNFOUND_SQL, with the full-source rule below).
export const HOUSE_CLOSE_SQL = "UPDATE earnings_events SET state = 'closed', close_reason = 'no_release', updated_at = ?2 WHERE state = 'expected' AND expected_date < ?1";
export const HOUSE_MISSING_SQL = "UPDATE earnings_events SET state = 'transcript_missing', poll_next_at = NULL, updated_at = ?2 WHERE state = 'released' AND call_at < ?1";
// The same in a private copy, whose transcripts come from a shared reader that may keep an event waiting for days: an event it is
// still asked about keeps its turn until ?3 (14 days after the call). One that nobody asks about is missing 48 h after the call.
export const HOUSE_MISSING_FEED_SQL = `UPDATE earnings_events SET state = 'transcript_missing', poll_next_at = NULL, updated_at = ?2 WHERE state = 'released' AND call_at < ?1
  AND (call_at < ?3 OR poll_next_at IS NULL OR watch_id IN (SELECT id FROM earnings_watch WHERE transcript_source IS NULL OR transcript_status = 'not_found'))`;
export const HOUSE_EXPIRE_SQL = "UPDATE earnings_candidates SET status = 'expired', last_status = COALESCE(last_status, 'expired'), updated_at = ?2 WHERE status = 'pending' AND created_at < ?1";

// --- Transcript polling ---------------------------------------------------------------------------
// Released events due a poll: a page whose index entry was just found first, then events whose call was less than
// FAST_UNTIL_HOURS ago (the 30-minute backstop polls after that use only the slots these leave), then oldest first (an
// event the host's per-tick limit left without a request keeps its older time, so it goes first next tick); watches
// with no transcript source, a disabled watch, or a source the probe found missing or robots refused are left out.
// ?1 now ?2 the fast window's start (now - FAST_UNTIL_HOURS)
// Up to 8 a pipeline (coverage and aux each), so due aux events never crowd a due coverage event out of the read; in
// each priority level (a page whose index entry was found, a call under 6 h old (?2), the oldest due) coverage first.
export const DUE_EVENTS_SQL = `SELECT id, watch_id, pipeline, subject, period_key, state, release_at, call_at, poll_next_at, poll_count, poll_last_status,
  transcript_candidate_url FROM (SELECT e.id, e.watch_id, e.pipeline, e.subject, e.period_key, e.state, e.release_at, e.call_at, e.poll_next_at,
    e.poll_count, e.poll_last_status, e.transcript_candidate_url, w.pipeline = 'coverage' AS coverage,
    ROW_NUMBER() OVER (PARTITION BY w.pipeline ORDER BY e.poll_last_status IS 'entry_found' DESC, e.call_at > ?2 DESC, e.poll_next_at, e.id) AS n
    FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id
    WHERE e.state = 'released' AND e.poll_next_at <= ?1 AND w.enabled = 1 AND w.transcript_source IS NOT NULL
      AND w.transcript_status NOT IN ('disallowed','not_found'))
  WHERE n <= 8
  ORDER BY poll_last_status IS 'entry_found' DESC, call_at > ?2 DESC, coverage DESC, poll_next_at, id`;
// The same in a private copy, which asks the shared reader (reader-feed.js): coverage first, then a call the list already has, then
// the oldest call. ?1 now ?2 a call before this is over (14 days)
export const DUE_FEED_SQL = `SELECT e.id, e.watch_id, e.period_key, e.release_at, e.call_at, e.call_at_source, e.poll_last_status, e.transcript_candidate_url
  FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id
  WHERE e.state = 'released' AND e.poll_next_at <= ?1 AND e.call_at >= ?2 AND w.enabled = 1 AND w.transcript_source IS NOT NULL
    AND w.transcript_status NOT IN ('disallowed','not_found')
  ORDER BY w.pipeline = 'coverage' DESC, COALESCE(e.poll_last_status, '') IN ('entry_found','not_ready') DESC, e.call_at, e.id`;
// A source robots.txt refused is asked for again a day later: in a copy no probe does it. ?1 checked before
export const WATCH_AGAIN_SQL = "UPDATE earnings_watch SET transcript_status = 'unchecked' WHERE transcript_status = 'disallowed' AND (transcript_checked_at IS NULL OR transcript_checked_at <= ?1)";
// One poll's outcome. ?1 event ?2 poll_next_at ?3 poll_last_status ?4 candidate: 0 keep, 1 set to ?5 (NULL clears)
// ?6 requests made (0/1) ?7 now ?8 missing (1: the 48 hours are over)
export const EVENT_POLL_SQL = `UPDATE earnings_events SET poll_next_at = CASE WHEN ?8 = 1 THEN NULL ELSE ?2 END, poll_last_status = ?3,
  transcript_candidate_url = CASE WHEN ?4 = 1 THEN ?5 ELSE transcript_candidate_url END, poll_count = poll_count + ?6,
  state = CASE WHEN ?8 = 1 THEN 'transcript_missing' ELSE state END, updated_at = ?7
  WHERE id = ?1 AND state = 'released'`;
// A ready transcript was stored. ?1 event ?2 now
export const EVENT_FOUND_SQL = `UPDATE earnings_events SET state = 'transcript_found', transcript_seen_at = COALESCE(transcript_seen_at, ?2), poll_next_at = NULL,
  poll_last_status = 'found', poll_count = poll_count + 1, updated_at = ?2 WHERE id = ?1 AND state = 'released'`;
// The transcript text (third party; never in doc_texts). Same sha for the event = the same text, kept once.
// ?1 universe ?2 event ?3 url ?4 title ?5 fetched_at ?6 sha256 ?7 full_chars ?8 chars ?9 bytes ?10 truncated ?11 body
export const TRANSCRIPT_INSERT_SQL = `INSERT INTO earnings_texts (universe_id, event_id, kind, trust, source, pipeline, item_id, url, title, fetched_at, sha256,
  full_chars, chars, bytes, truncated, entity_ok, body)
  VALUES (?1, ?2, 'transcript', 'third_party', 'stockanalysis', NULL, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11)
  ON CONFLICT (event_id, kind, sha256) DO NOTHING`;
// The probe's verdict on a watch's source. ?1 watch ?2 status ?3 now
export const WATCH_STATUS_SQL = "UPDATE earnings_watch SET transcript_status = ?2, transcript_checked_at = ?3 WHERE id = ?1";

// --- Terms watch ----------------------------------------------------------------------------------
export const TERMS_PAUSE_UNTIL = "9999-12-31T00:00:00Z"; // only POST /v1/admin/earnings host_resume ends it
export const TERMS_EVERY_MS = 7 * 86_400_000;
export const TERMS_RETRY_MS = 3_600_000;
// ?1 host ?2 sha ?3 now ?4 changed (1: pause the host until an admin resumes it)
export const TERMS_PUT_SQL = `UPDATE earnings_hosts SET terms_sha = ?2, terms_at = ?3,
  terms_changed_at = CASE WHEN ?4 = 1 THEN ?3 ELSE terms_changed_at END,
  paused_until = CASE WHEN ?4 = 1 THEN '${TERMS_PAUSE_UNTIL}' ELSE paused_until END,
  pause_reason = CASE WHEN ?4 = 1 THEN 'terms_changed' ELSE pause_reason END WHERE host = ?1`;

// The text of the terms page, kept so that a person can see what changed: pieces of at most TERMS_PIECE characters under
// "terms_text:new:<n>", n from 1. A changed page moves the text before it to "terms_text:old:<n>" (what was there goes).
export const TERMS_PIECE = 4000;
export function termsPieces(text) {
  const out = [];
  for (let i = 0, end; i < text.length; i = end) {
    end = Math.min(i + TERMS_PIECE, text.length);
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;   // never half a character
    out.push(text.slice(i, end));
  }
  return out;
}
export const TERMS_OLD_SQL = ["DELETE FROM earnings_state WHERE key GLOB 'terms_text:old:*'",
  "UPDATE earnings_state SET key = 'terms_text:old:' || substr(key, 16) WHERE key GLOB 'terms_text:new:*'"];
// ?1 the pieces as a JSON list
export const TERMS_TEXT_SQL = `INSERT INTO earnings_state (key, value) SELECT 'terms_text:new:' || (key + 1), value FROM json_each(?1) WHERE true
  ON CONFLICT (key) DO NOTHING`;

// --- Owner-pasted URLs ----------------------------------------------------------------------------
// A paste_url action is fetched once by the tick (sub-stage "paste") and answered by one paste_result action
// (ref_id = the paste's id). While one tick works on a paste it holds a lock row in earnings_state, taken just before
// that paste's work, so two ticks running at once never both fetch it; a lock older than PASTE_LOCK_STALE_MS with no
// result is answered "interrupted" (the fetch may have been made: never again).
export const PASTES_PER_TICK = 2;
export const PASTE_WINDOW_MS = 7 * 86_400_000;   // pastes are taken up for this long
export const PASTE_LOCK_STALE_MS = 2 * 60_000;
export const pasteLockKey = (id) => `paste_lock:${Number(id)}`;
// The oldest unanswered pastes. ?1 pasted since
export const PENDING_PASTES_SQL = `SELECT a.id, a.event_id, a.url, a.kind, a.via, e.watch_id, e.period_key, e.state, e.release_at, e.expected_date,
  (SELECT l.value FROM earnings_state l WHERE l.key = 'paste_lock:' || a.id) AS locked_at
  FROM earnings_actions a JOIN earnings_events e ON e.id = a.event_id
  WHERE a.action = 'paste_url' AND a.at >= ?1
    AND NOT EXISTS (SELECT 1 FROM earnings_actions r WHERE r.action = 'paste_result' AND r.ref_id = a.id)
  ORDER BY a.id LIMIT ${PASTES_PER_TICK}`;
// The same where a link to the transcript site can wait for days (the desk's pause, or a private copy's two places an hour): one
// link of that site beside two of other sites, so waiting ones never hold up the rest; that one last, as its answer can take
// longest. reached: where a link got to before it had to wait (reader-feed.js). ?1 pasted since
export const PENDING_PASTES_APART_SQL = `SELECT id, event_id, url, kind, via, watch_id, period_key, state, release_at, expected_date, locked_at, reached
  FROM (SELECT a.id, a.event_id, a.url, a.kind, a.via, e.watch_id, e.period_key, e.state, e.release_at, e.expected_date, a.url LIKE 'https://stockanalysis.com/%' AS site,
    (SELECT l.value FROM earnings_state l WHERE l.key = 'paste_lock:' || a.id) AS locked_at,
    (SELECT l.value FROM earnings_state l WHERE l.key = 'paste_at:' || a.id) AS reached,
    ROW_NUMBER() OVER (PARTITION BY a.url LIKE 'https://stockanalysis.com/%' ORDER BY a.id) AS n
    FROM earnings_actions a JOIN earnings_events e ON e.id = a.event_id
    WHERE a.action = 'paste_url' AND a.at >= ?1
      AND NOT EXISTS (SELECT 1 FROM earnings_actions r WHERE r.action = 'paste_result' AND r.ref_id = a.id))
  WHERE n <= CASE WHEN site THEN 1 ELSE ${PASTES_PER_TICK} END ORDER BY site, id`;
export const pasteAtKey = (id) => `paste_at:${Number(id)}`;
// Taken only while the paste has no answer: a tick that read the paste before another tick answered it (and dropped
// its lock) gets no lock and never fetches it again. ?1 key ?2 now ?3 paste id
export const PASTE_LOCK_SQL = `INSERT INTO earnings_state (key, value) SELECT ?1, ?2
  WHERE NOT EXISTS (SELECT 1 FROM earnings_actions r WHERE r.action = 'paste_result' AND r.ref_id = ?3)
  ON CONFLICT (key) DO NOTHING`;
export const PASTE_UNLOCK_SQL = "DELETE FROM earnings_state WHERE key = ?1";
// ?1 event ?2 kind ?3 sha256
export const TEXT_BY_SHA_SQL = "SELECT id FROM earnings_texts WHERE event_id = ?1 AND kind = ?2 AND sha256 = ?3";
// ?1 universe ?2 event ?3 kind ?4 trust ?5 url ?6 title ?7 fetched_at ?8 sha256 ?9 full_chars ?10 chars ?11 bytes ?12 truncated ?13 body
export const PASTE_TEXT_SQL = `INSERT INTO earnings_texts (universe_id, event_id, kind, trust, source, pipeline, item_id, url, title, fetched_at, sha256,
  full_chars, chars, bytes, truncated, entity_ok, body)
  VALUES (?1, ?2, ?3, ?4, 'owner_url', NULL, NULL, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13)
  ON CONFLICT (event_id, kind, sha256) DO NOTHING`;
// An accepted paste is full-source text: a released or missing event moves to transcript_found and stops polling.
// ?1 event ?2 now
export const PASTE_EVENT_SQL = `UPDATE earnings_events SET
  state = CASE WHEN state IN ('released','transcript_missing') THEN 'transcript_found' ELSE state END,
  transcript_seen_at = CASE WHEN state IN ('released','transcript_missing','transcript_found') THEN COALESCE(transcript_seen_at, ?2) ELSE transcript_seen_at END,
  poll_next_at = CASE WHEN state IN ('released','transcript_missing') THEN NULL ELSE poll_next_at END,
  poll_last_status = CASE WHEN state IN ('released','transcript_missing') THEN 'owner_url' ELSE poll_last_status END,
  updated_at = ?2 WHERE id = ?1`;
// One answer per paste. ?1 event ?2 paste id ?3 now ?4 final url (or NULL) ?5 kind ?6 value
export const PASTE_RESULT_SQL = `INSERT INTO earnings_actions (event_id, summary_id, ref_id, action, actor, via, at, url, kind, value, note, request_id)
  SELECT ?1, NULL, ?2, 'paste_result', 'zenith', 'cron', ?3, ?4, ?5, ?6, NULL, NULL
  WHERE NOT EXISTS (SELECT 1 FROM earnings_actions r WHERE r.action = 'paste_result' AND r.ref_id = ?2)`;

// --- Full-source text -----------------------------------------------------------------------------
// The one predicate of "full-source text" (the poll state machine, the fire due rule and the claim stage
// share it): a text that names the company (entity_ok 1) and is any transcript, remarks the owner pasted, or EDGAR
// remarks of a watch with no transcript source. A text that failed the company check never counts: the verifier
// judges only entity_ok 1 texts, so no full summary could ever post from it (transcripts and pastes that fail the
// check are never stored; EDGAR remarks are stored with entity_ok 0 and stay first-take context).
export function fullSourceText(t, w) {
  if (!(t?.entity_ok === 1 || t?.entity_ok === true)) return false;
  return t.kind === "transcript"
    || (t.kind === "remarks" && t.source === "owner_url")
    || (t.kind === "remarks" && t.source === "edgar" && (w?.transcript_source == null));
}
// The same predicate in SQL, over earnings_texts alias t and earnings_watch alias w.
export const FULL_SOURCE_SQL = "(t.entity_ok = 1 AND (t.kind = 'transcript' OR (t.kind = 'remarks' AND t.source = 'owner_url') OR (t.kind = 'remarks' AND t.source = 'edgar' AND w.transcript_source IS NULL)))";
// Housekeeping, before HOUSE_MISSING_SQL: an event of a watch with no transcript source that is transcript_found only
// because EDGAR remarks that failed the company check once counted as full-source text has none, so it goes back to
// released with no transcript seen (its first take is due; HOUSE_MISSING_SQL marks it missing 48 h after the call).
// Events with any full-source text, and events of a watch that has a transcript source, never change. ?1 now
export const HOUSE_UNFOUND_SQL = `UPDATE earnings_events SET state = 'released', transcript_seen_at = NULL, updated_at = ?1
  WHERE state = 'transcript_found'
    AND watch_id IN (SELECT id FROM earnings_watch WHERE transcript_source IS NULL)
    AND EXISTS (SELECT 1 FROM earnings_texts r WHERE r.event_id = earnings_events.id AND r.kind = 'remarks' AND r.source = 'edgar' AND r.entity_ok = 0)
    AND NOT EXISTS (SELECT 1 FROM earnings_texts t JOIN earnings_watch w ON w.id = earnings_events.watch_id
      WHERE t.event_id = earnings_events.id AND ${FULL_SOURCE_SQL})`;

// --- Texts ----------------------------------------------------------------------------------------
export async function sha256Hex(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The legal ending of a company name ("Testco, Inc.", "Testco & Co., Ltd."). Words that are part of the name
// (Holdings, Group, Technologies) are not endings.
const LEGAL_END_RE = new RegExp(String.raw`[\s,]+(?:(?:&|and)\s+)?(?:inc(?:orporated)?|(?:public benefit )?corp(?:oration)?|co(?:mpany)?|ltd|limited`
  + String.raw`|p\.?l\.?c|p\.?b\.?c|l\.?l\.?c|l\.?l?\.?p|n\.?v|b\.?v|s\.?a\.?(?:b\.?)?(?:\s+de\s+c\.?v)?|s\.?a\.?s|s\.?p\.?a|s\.?e|a\.?g|gmbh|kgaa|ab|asa|a/?s|oyj?|pty)\.?$`, "i");
function dropLegalEnd(s) {
  for (let was = null; was !== s;) { was = s; s = s.replace(LEGAL_END_RE, ""); }
  return s;
}
export const SHORT_NAME_MIN = 4;
// The name without its legal ending ("Testco"), or null when it has none or fewer than SHORT_NAME_MIN letters and digits are left.
export function shortName(name) {
  const full = foldText(String(name || ""), { lower: false })?.C || "";
  const s = dropLegalEnd(full);
  return s !== full && (s.match(/[\p{L}\p{N}]/gu) || []).length >= SHORT_NAME_MIN ? s : null;
}
// The short name as whole words in text (folded, case kept), in any case but all lower case: "Target" the company, not
// "our target" (unless the name itself is written so).
function namesShort(text, short) {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(short)}(?![\\p{L}\\p{N}])`, "giu");
  for (const [m] of text.matchAll(re)) if (m !== m.toLowerCase() || short === short.toLowerCase()) return true;
  return false;
}
// The company a page's title is about, folded: what stands before "(", "Q1".."Q4" or "Earnings" -> [as written, without its legal ending].
const TITLE_MAX = 300;   // a page's title is third-party text of any length; its company stands at the start
function titleNames(title) {
  const s = (foldText(String(title || "").slice(0, TITLE_MAX))?.C || "").split(/\(|\bq[1-4]\b|\bearnings\b/, 1)[0].replace(/[\s,:|-]+$/, "");
  return s ? [s, dropLegalEnd(s)] : [];
}
// 1 when the folded text names the watch: its display name, an alias, or (as a whole word) its ticker. Speakers seldom
// say the full name, so the page's own <title> counts too:
//   tickerOk (the title was checked to carry the watch's ticker): a name anywhere in the title, or a name without its
//   legal ending in the title or the text. The title's parentheses are left out, so "Otherco (TST)" alone names nobody.
//   Otherwise: the company the title is about must be the watch's, each with or without its legal ending, so
//   "Testco Robotics" is not Testco PBC, and a page of another company that only mentions Testco is not its call.
export function entityOk(text, w, { title = null, tickerOk = false } = {}) {
  const T = foldText(String(text || ""))?.C;
  if (!T) return 0;
  const names = [w?.display_name, ...(w?.aliases || [])];
  const full = names.map((n) => foldText(String(n || ""))?.C).filter((n) => n && n.length >= 2);
  if (full.some((n) => T.includes(n))) return 1;
  const t = foldText(String(w?.ticker || ""))?.C;
  if (t && new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRe(t)}(?:$|[^\\p{L}\\p{N}])`, "u").test(T)) return 1;
  const shorts = names.map(shortName).filter(Boolean);
  if (!tickerOk) {
    const known = [...full, ...shorts.map((n) => n.toLowerCase())];
    return titleNames(title).some((n) => known.includes(n)) ? 1 : 0;
  }
  const head = String(title || "").replace(/\([^()]*\)/g, " ");
  const H = foldText(head)?.C || "";
  if (full.some((n) => H.includes(n))) return 1;
  if (shorts.length) for (const s of [head, text]) {
    const C = foldText(String(s), { lower: false })?.C || "";
    if (shorts.some((n) => namesShort(C, n))) return 1;
  }
  return 0;
}
// Code points and UTF-8 bytes of a stored body.
export function measure(body) {
  let chars = 0;
  for (const _ of body) chars++; // eslint-disable-line no-unused-vars
  return { chars, bytes: new TextEncoder().encode(body).length };
}
