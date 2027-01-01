// One mail, from its arrival to the pool, and the cron that takes up what did not get there.
//
// A mail is stored before anything is read from it, as it came but for its spacing (rawOf). If that fails, the error goes on
// to Cloudflare, which then answers the sender with a temporary error (4xx), and the sender tries again. setReject would be a permanent one (5xx) and
// lose the mail, so it is never called (developers.cloudflare.com/email-service/api/route-emails/email-handler/, "Error
// handling"). Once it is stored nothing here fails towards the sender: the mail waits with a next_at, and the cron judges
// it again from its raw form. That holds for a pool that does not answer, for an address whose rule is void, and for a
// run that was cut off. A mail that comes twice is filed once, because both give the pool the same address.
//
// Log lines hold counts and state words, never an address, a subject or a text.
import { readRule } from "./rules.js";
import { field, readMail, readable } from "./mime.js";
import { checkSender } from "./sender.js";
import { BODY_MAX, confirms, storyOf, titleKey } from "./story.js";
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
  rule: "SELECT rule FROM rules WHERE address = ?1",
  one: "SELECT id, rcpt, envelope_from, received_at, raw, released FROM mails WHERE id = ?1",
  // Takes a title, unless another story has it, of whatever source (two sources can be one company's) and whatever number. Looked up
  // and taken in one statement, because two mails can come at the same moment.
  title: `UPDATE mails SET title = ?2, title_key = ?3, mark = ?4 WHERE id = ?1
  AND NOT EXISTS (SELECT 1 FROM mails WHERE title_key = ?3 AND mark <> ?4)`,
  // ?13: 1 when the mail is to be looked at again; its next_at then stands. ?14: the most of raw that is kept, NULL for all.
  settle: `UPDATE mails SET state = ?2, reason = ?3, header_from = ?4, subject = ?5, message_id = ?6, list_id = ?7, auth = ?8, body = ?9,
  source_key = ?10, pool_url = ?11, published = ?12,
  cut = CASE WHEN length(raw) > ?14 THEN 1 ELSE cut END, raw = CASE WHEN length(raw) > ?14 THEN substr(raw, 1, ?14) ELSE raw END,
  next_at = CASE ?13 WHEN 1 THEN next_at END WHERE id = ?1`,
  empty: `UPDATE mails SET raw = NULL, body = NULL WHERE id IN (SELECT id FROM mails
  WHERE raw IS NOT NULL AND next_at IS NULL AND received_at < ?1 ORDER BY received_at LIMIT ?2)`,
  drop: "DELETE FROM mails WHERE id IN (SELECT id FROM mails WHERE received_at < ?1 ORDER BY received_at LIMIT ?2)",
});
// All that is ever sent to the pool. notified 0 and no category, as its own reader writes a new article that is not of a
// source's first poll (news-monitor, src/db.js).
export const POOL_SQL = Object.freeze({
  file: `INSERT OR IGNORE INTO items (source_key, url, title, published, category, first_seen, notified, body)
  VALUES (?1, ?2, ?3, ?4, NULL, ?5, 0, ?6)`,
  same: "SELECT id FROM items WHERE source_key = ?1 AND url = ?2",
});

const iso = (ms) => new Date(ms).toISOString();
const pause = (tries) => PAUSES_MIN[Math.min(tries, PAUSES_MIN.length - 1)] * 60_000;
const failed = (what, e) => console.error(`mail ${what} failed`, e?.name || "Error");

// The mail as one character per byte, and whether it was cut. A byte over 127 takes two in the database. Of a run of spaces and tabs one
// space is kept, before anything is counted: a signature allows any number of them, so whoever sends a genuine mail again could
// push its text past a limit and make another mail of it.
export async function rawOf(stream, max = RAW_MAX) {
  const reader = stream.getReader(), out = [], text = () => out.join("").replaceAll("\0", " "); // SQLite ends a text at a zero
  let blank = false;
  for (let room = max; ;) {
    const { done, value } = await reader.read();
    if (done) return { raw: text(), cut: false };
    const kept = new Uint8Array(value.length);
    let end = 0, n = 0;
    for (; end < value.length && room > 1; end++) {
      const b = value[end], was = blank;
      blank = b === 32 || b === 9;
      if (blank && was) continue;
      kept[n++] = blank ? 32 : b;
      room -= b > 127 ? 2 : 1;
    }
    for (let i = 0; i < n; i += 8192) out.push(String.fromCharCode(...kept.subarray(i, Math.min(n, i + 8192))));
    if (end < value.length) {
      await reader.cancel().catch(() => {});
      return { raw: text(), cut: true };
    }
  }
}

// "filed", or "known" when this very mail is there already: its address holds its mark (story.js).
async function file(pool, s, now) {
  if ((await pool.prepare(POOL_SQL.file).bind(s.source_key, s.url, s.title, s.published, iso(now), s.body).run()).meta.changes) return "filed";
  if (!(await pool.prepare(POOL_SQL.same).bind(s.source_key, s.url).first())) throw new Error("the pool neither took the row nor has it");
  return "known";
}

// The first of its titles that no other story has. Of two stories with one title a copy grades one.
async function titled(db, id, { titles, mark }) {
  for (const title of titles) if ((await db.prepare(SQL.title).bind(id, title, titleKey(title), mark).run()).meta.changes) return title;
  return titles.at(-1);
}

// Judges a stored mail, files it and writes down what became of it. Returns the state.
async function settle(env, { id, rcpt, envelope_from, received_at, raw, released }, now) {
  const row = await env.DB.prepare(SQL.rule).bind(rcpt).first(), { rule, problem } = row ? readRule(rcpt, row.rule) : {}, mail = readMail(raw);
  const sender = checkSender(mail, rule?.from ?? [], envelope_from), received = Date.parse(received_at);
  let state = "kept", story = null, again = problem ? 1 : 0;
  let reason = !row ? "no_rule" : problem ? "bad_rule" : sender.reason;
  if (problem) console.error("mail rule void:", problem);
  // From somebody proved, and not the company's sender: a sign-up is often answered from another address than its news, and at first the
  // sender of the news is not known at all.
  const unknown = rule?.kind === "company" && reason === "other_sender";
  if (unknown) reason = !released && confirms(mail) ? "confirm" : rule.from.length ? reason : "no_check";
  // All of such a mail stays: with the check put right it can be a release.
  const most = reason && !unknown && ["no_rule", sender.reason].includes(reason) ? STRANGER_MAX : null;
  if (!reason) {
    story = await storyOf(mail, rule, received, { fromProved: sender.fromProved, released: Boolean(released) });
    reason = story.reason ?? null;
    if (!reason) story.title = await titled(env.DB, id, story);
  }
  if (!reason) {
    try { state = await file(env.POOL, story, now); } catch (e) {
      failed("filing", e);
      [state, reason, again] = ["waiting", "pool", 1];
    }
  }
  const said = (name, max) => readable(field(mail.fields, name)).slice(0, max) || null;
  await env.DB.prepare(SQL.settle).bind(id, state, reason, said("from", 500), said("subject", 1000), said("message-id", 500), said("list-id", 500), sender.auth,
    shown(mail.text).slice(0, BODY_MAX), story?.source_key ?? null, story?.url ?? null, story?.published ?? null, again, most).run();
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
    const due = (await env.DB.prepare(SQL.due).bind(iso(now), PER_TICK).all()).results;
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
