// One mail, from its arrival to the pool, and the cron that takes up what did not get there.
//
// A mail is stored as it came before anything is read from it. If that fails, the error goes on to Cloudflare, which then
// answers the sender with a temporary error (4xx), and the sender tries again. setReject would be a permanent one (5xx) and
// lose the mail, so it is never called (developers.cloudflare.com/email-service/api/route-emails/email-handler/, "Error
// handling"). Once it is stored nothing here fails towards the sender: the mail waits with a next_at, and the cron judges
// it again from its raw form. That holds for a pool that does not answer, for rules that are missing or wrong, and for a
// run that was cut off. A mail that comes twice is filed once, because both give the pool the same address.
//
// Log lines hold counts and state words, never an address, a subject or a text.
import { rulesOf } from "./rules.js";
import { field, readMail, readable } from "./mime.js";
import { checkSender } from "./sender.js";
import { BODY_MAX, near, storyOf, titleAmong, words } from "./story.js";
import { shown } from "./text.js";

export const RAW_MAX = 1_800_000; // bytes as D1 stores them: 2,000,000 is its limit for a row
export const PAUSES_MIN = [2, 2, 5, 10, 20, 30];
export const STRANGER_MAX = 50_000; // characters kept of a mail from nobody we know: else strangers could fill the database
export const PER_TICK = 20;
export const FULL_DAYS = 30, ROW_DAYS = 180, CLEAN_ROWS = 50;
const DAY = 86_400_000;

export const SQL = Object.freeze({
  store: `INSERT INTO mails (received_at, rcpt, envelope_from, size, cut, next_at, raw) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  due: "SELECT id, next_at, tries FROM mails WHERE next_at <= ?1 AND raw IS NOT NULL ORDER BY next_at LIMIT ?2",
  claim: "UPDATE mails SET tries = tries + 1, next_at = ?3 WHERE id = ?1 AND next_at = ?2",
  one: "SELECT id, rcpt, envelope_from, received_at, raw FROM mails WHERE id = ?1",
  // The mails before this one with the same title, of whatever source: two sources can be one company's.
  earlier: "SELECT title, text_key, published FROM mails WHERE title_key = ?1 AND id < ?2 ORDER BY id DESC LIMIT 200",
  // ?14: 1 when the mail is to be looked at again; its next_at then stands. ?17: the most of raw that is kept, NULL for all.
  settle: `UPDATE mails SET state = ?2, reason = ?3, header_from = ?4, subject = ?5, message_id = ?6, list_id = ?7, auth = ?8, body = ?9,
  source_key = ?10, pool_url = ?11, title = ?12, published = ?13, title_key = ?15, text_key = ?16,
  cut = CASE WHEN length(raw) > ?17 THEN 1 ELSE cut END, raw = CASE WHEN length(raw) > ?17 THEN substr(raw, 1, ?17) ELSE raw END,
  next_at = CASE ?14 WHEN 1 THEN next_at END WHERE id = ?1`,
  empty: `UPDATE mails SET raw = NULL, body = NULL WHERE id IN (SELECT id FROM mails
  WHERE raw IS NOT NULL AND next_at IS NULL AND received_at < ?1 ORDER BY received_at LIMIT ?2)`,
  drop: "DELETE FROM mails WHERE id IN (SELECT id FROM mails WHERE received_at < ?1 ORDER BY received_at LIMIT ?2)",
});
// All that is ever sent to the pool. notified 0 and no category, as its own reader writes a new article that is not of a
// source's first poll (news-monitor, src/db.js).
export const POOL_SQL = Object.freeze({
  file: `INSERT OR IGNORE INTO items (source_key, url, title, published, category, first_seen, notified, body)
  VALUES (?1, ?2, ?3, ?4, NULL, ?5, 0, ?6)`,
  same: "SELECT title, published, body FROM items WHERE source_key = ?1 AND url = ?2",
});

const iso = (ms) => new Date(ms).toISOString();
const pause = (tries) => PAUSES_MIN[Math.min(tries, PAUSES_MIN.length - 1)] * 60_000;
const failed = (what, e) => console.error(`mail ${what} failed`, e?.name || "Error");

// The mail as one character per byte, and whether it was cut. A byte over 127 takes two in the database.
export async function rawOf(stream, max = RAW_MAX) {
  const reader = stream.getReader(), out = [], text = () => out.join("").replaceAll("\0", " "); // SQLite ends a text at a zero
  for (let room = max; ;) {
    const { done, value } = await reader.read();
    if (done) return { raw: text(), cut: false };
    let end = 0;
    while (end < value.length && room > 1) room -= value[end++] > 127 ? 2 : 1;
    for (let i = 0; i < end; i += 8192) out.push(String.fromCharCode(...value.subarray(i, Math.min(end, i + 8192))));
    if (end < value.length) {
      await reader.cancel().catch(() => {});
      return { raw: text(), cut: true };
    }
  }
}

// "filed" or "known", and the address. A link in a mail need not be this story's own (a list may link the same page every
// day), a notice can be corrected under its number and subject, and an alert can come again in the same words. So an address that
// is taken counts as this story only when title and text are the same too, and the time as well where there is no number. Else the mail gets an address of its own: a story twice is better than one that is missing.
async function file(pool, s, now) {
  const put = async (url) => (await pool.prepare(POOL_SQL.file).bind(s.source_key, url, s.title, s.published, iso(now), s.body).run()).meta.changes > 0;
  if (await put(s.url)) return { state: "filed", url: s.url };
  const had = await pool.prepare(POOL_SQL.same).bind(s.source_key, s.url).first();
  if (!had) throw new Error("the pool neither took the row nor has it");
  if (had.title === s.title && words(had.body) === words(s.body) && (s.numbered || near(had.published, s.published))) return { state: "known", url: s.url };
  return { state: (await put(s.spare)) ? "filed" : "known", url: s.spare };
}

// Judges a stored mail, files it and writes down what became of it. Returns the state.
async function settle(env, { id, rcpt, envelope_from, received_at, raw }, now) {
  const rules = rulesOf(env), mail = readMail(raw), rule = rules?.get(rcpt);
  const sender = checkSender(mail, rule?.from ?? [], envelope_from), received = Date.parse(received_at);
  let state = "kept", url = null, story = null, again = 0;
  let reason = !rules ? "rules" : !rule ? "no_rule" : sender.reason;
  if (!rules) again = 1;
  const most = rules && reason ? STRANGER_MAX : null;
  if (!reason) {
    story = await storyOf(mail, rule, received);
    reason = story.reason ?? null;
    if (!reason) story.title = titleAmong(story, (await env.DB.prepare(SQL.earlier).bind(story.title_key, id).all()).results);
  }
  if (!reason) {
    try { ({ state, url } = await file(env.POOL, story, now)); } catch (e) {
      failed("filing", e);
      [state, reason, again] = ["waiting", "pool", 1];
    }
  }
  const said = (name, max) => readable(field(mail.fields, name)).slice(0, max) || null;
  await env.DB.prepare(SQL.settle).bind(id, state, reason, said("from", 500), said("subject", 1000), said("message-id", 500), said("list-id", 500), sender.auth,
    shown(mail.text).slice(0, BODY_MAX), story?.source_key ?? null, url ?? story?.url ?? null, story?.title ?? null, story?.published ?? null, again, story?.title_key ?? null, story?.text_key ?? null, most).run();
  return { state, reason };
}

export async function take(message, env, { now = Date.now() } = {}) {
  const { raw, cut } = await rawOf(message.raw), rcpt = String(message.to ?? "").trim().toLowerCase().slice(0, 320);
  const envelope_from = String(message.from ?? "").slice(0, 320), received_at = iso(now);
  const stored = await env.DB.prepare(SQL.store).bind(received_at, rcpt, envelope_from, Number(message.rawSize) || null, cut ? 1 : 0, iso(now + pause(0)), raw).run();
  try {
    const { state, reason } = await settle(env, { id: stored.meta.last_row_id, rcpt, envelope_from, received_at, raw }, now);
    console.log("mail", JSON.stringify({ state, reason, cut }));
  } catch (e) { failed("reading", e); } // stored: the cron takes it up
}

export async function tick(env, { now = Date.now() } = {}) {
  const states = {};
  try {
    // Without rules nothing can be judged; what waits is due the moment they are right.
    const due = rulesOf(env) ? (await env.DB.prepare(SQL.due).bind(iso(now), PER_TICK).all()).results : [];
    for (const { id, next_at, tries } of due) {
      // Taken first, with its next turn already written: a mail that breaks this run does not hold up the others.
      if (!(await env.DB.prepare(SQL.claim).bind(id, next_at, iso(now + pause(tries + 1))).run()).meta.changes) continue;
      try {
        const { state } = await settle(env, await env.DB.prepare(SQL.one).bind(id).first(), now);
        states[state] = (states[state] ?? 0) + 1;
      } catch (e) { failed("reading", e); }
    }
    const clean = async (sql, days) => (await env.DB.prepare(sql).bind(iso(now - days * DAY), CLEAN_ROWS).run()).meta.changes;
    const dropped = await clean(SQL.drop, ROW_DAYS), emptied = await clean(SQL.empty, FULL_DAYS);
    if (due.length || emptied || dropped) console.log("mail tick", JSON.stringify({ ...states, emptied, dropped }));
  } catch (e) { failed("tick", e); }
}
