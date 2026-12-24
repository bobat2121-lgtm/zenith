// Earnings summaries: the owner's actions on an event (switch EARNINGS; POST /v1/earnings/action for the app and admin
// tokens; earningsAction is also the handler an owner surface calls with its own sign-in).
//   paste_url     { event_id, url, kind? }  an https page the owner points at (kind transcript, the default, or remarks):
//                 queued and fetched once by the next cron tick (earnings-tick.js "paste"), never retried; the owner may
//                 paste again. A released event only (else 409). At most 5 pastes per event per UTC day. A
//                 www.stockanalysis.com URL is stored as stockanalysis.com; another name under it is refused, and in a private
//                 copy every page of it that is not the page of one call.
//   mark_wrong    { event_id, summary_id, note? }  flags one stored summary of the event; the card is never hidden.
//   regenerate    { event_id }  summarize only: the stage the claim route gives is due again under a new fire
//                 generation (earnings-fire.js, reason owner_regenerate). At most 3 per event per UTC day.
//   set_call_time { event_id, call_at }  the call's start (ISO with a zone), within the release - 2 h ... + 7 days (an
//                 event not yet released: its expected date, ET midnight): call_at_source 'owner'; the poll schedule of
//                 a released event is recomputed from it.
// Answers: 200 (below), 400 validation, 404 unknown event or summary, 409 off (no statement) or summaries off
// (regenerate under detect, no statement) or nothing to regenerate or a paste on an event not released, 429 over a
// daily cap. Each action is one append-only earnings_actions row with the caller's actor and via: portal (an owner
// sign-in on the portal), app (the app token) or admin (the admin token, and any caller not known to be the owner).
// Only a portal or app paste may name a host the stage never fetches by itself (earnings-net.js NEVER_AUTO); an admin
// paste of one is answered "denylisted" with no request. The URL is checked here and again on every redirect hop of its fetch
// (pasteUrlCheck / pasteHopProblem), stored as parsed (the form fetched and shown) and always shown escaped.
// Earnings code writes only earnings_* tables.
import { json } from "./lib.js";
import { etToUtc } from "./et.js";
import { earningsMode } from "./earnings-mode.js";
import { pasteUrlCheck } from "./earnings-net.js";
import { nextPollAt } from "./earnings-poll.js";
import { feedNextAt } from "./reader-feed.js";
import { bodyOf } from "./earnings-api.js";

export const ACTIONS = Object.freeze(["paste_url", "mark_wrong", "regenerate", "set_call_time"]);
export const PASTE_KINDS = Object.freeze(["transcript", "remarks"]);
export const PASTES_PER_DAY = 5;
export const REGENERATES_PER_DAY = 3;
export const NOTE_MAX = 500;
export const ACTION_BODY_MAX = 8 * 1024;
export const CALL_BEFORE_MS = 2 * 3_600_000;
export const CALL_AFTER_MS = 7 * 86_400_000;
const ISO_ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isId = (x) => Number.isSafeInteger(x) && x > 0;
const iso = (ms) => new Date(ms).toISOString();

// Who acted, as an action row records it. via: portal | app | admin.
export function viaOf(who) {
  const v = String(who?.via ?? "");
  if (v === "portal" || v === "session" || v === "access" || v === "gate") return "portal";
  if (v === "token" && who?.actor === "app") return "app";
  return "admin";
}
const actorOf = (who, via) => String(who?.actor || via).slice(0, 80);

// The event, its watch's poll fields, whether it has a text, its owner-action counts (the fire generation) and,
// for mark_wrong, whether the summary is the event's. ?1 event ?2 summary id or NULL
export const ACTION_EVENT_SQL = `SELECT e.id, e.state, e.release_at, e.expected_date, e.call_at, e.call_at_source, e.poll_next_at, w.transcript_source,
  EXISTS (SELECT 1 FROM earnings_texts t WHERE t.event_id = e.id) AS has_text,
  (SELECT COUNT(*) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'regenerate') AS regen_n,
  (SELECT COUNT(*) FROM earnings_actions a WHERE a.event_id = e.id AND a.action = 'paste_result' AND a.value = 'stored') AS paste_n,
  (SELECT s.id FROM earnings_summaries s WHERE s.id = ?2 AND s.event_id = e.id) AS summary_id
  FROM earnings_events e JOIN earnings_watch w ON w.id = e.watch_id WHERE e.id = ?1`;
// One action row; with a cap (?12 not NULL) only while fewer than ?12 rows of the action exist for the event since ?13.
// ?1 event ?2 summary ?3 action ?4 actor ?5 via ?6 at ?7 url ?8 kind ?9 value ?10 note ?11 request_id ?12 cap ?13 day start
export const ACTION_INSERT_SQL = `INSERT INTO earnings_actions (event_id, summary_id, ref_id, action, actor, via, at, url, kind, value, note, request_id)
  SELECT ?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
  WHERE ?12 IS NULL OR (SELECT COUNT(*) FROM earnings_actions WHERE event_id = ?1 AND action = ?3 AND at >= ?13) < ?12`;
// ?1 event ?2 call_at ?3 recompute (1: poll_next_at = ?4) ?4 poll_next_at ?5 now
export const CALL_TIME_SQL = `UPDATE earnings_events SET call_at = ?2, call_at_source = 'owner',
  poll_next_at = CASE WHEN ?3 = 1 THEN ?4 ELSE poll_next_at END, updated_at = ?5 WHERE id = ?1`;

// The request's body (at most ACTION_BODY_MAX bytes), then earningsAction. Off: 409 before the body is read.
export async function earningsActionRoute(env, request, who) {
  if (earningsMode(env) === "off") return json({ error: "earnings is off" }, 409);
  const { body, res } = await bodyOf(request, ACTION_BODY_MAX);
  if (res) return res;
  return earningsAction(env, body, who);
}

// Checks of the body alone (no statement). -> { a } (the action's fields) | { res } (400).
function validate(env, body) {
  const bad = (error) => ({ res: json({ error }, 400) });
  if (!isObj(body)) return bad("body must be a JSON object");
  const action = body.action;
  if (!ACTIONS.includes(action)) return bad(`action must be one of ${ACTIONS.join(", ")}`);
  if (!isId(body.event_id)) return bad("event_id must be a positive integer");
  const a = { action, event_id: body.event_id };
  if (action === "paste_url") {
    const u = pasteUrlCheck(body.url, { callPage: Boolean(env.FEED) });
    if (u.error) return bad(u.error);
    const kind = body.kind ?? "transcript";
    if (!PASTE_KINDS.includes(kind)) return bad("kind must be transcript or remarks");
    Object.assign(a, { url: u.url, kind });
  } else if (action === "mark_wrong") {
    if (!isId(body.summary_id)) return bad("summary_id must be a positive integer");
    const note = body.note ?? null;
    if (note !== null && (typeof note !== "string" || note.length > NOTE_MAX)) return bad(`note must be text of at most ${NOTE_MAX} characters`);
    Object.assign(a, { summary_id: body.summary_id, note: note === null || !note.trim() ? null : note });
  } else if (action === "set_call_time") {
    const v = body.call_at;
    const ms = typeof v === "string" && ISO_ZONED.test(v) ? Date.parse(v) : NaN;
    if (!Number.isFinite(ms)) return bad("call_at must be an ISO date-time with a zone (Z or +hh:mm)");
    a.call_ms = ms;
  }
  return { a };
}

// -> Response. who: lib.js whoFor (tokens) or an owner surface's sign-in.
export async function earningsAction(env, body, who, { now = Date.now() } = {}) {
  const mode = earningsMode(env);
  if (mode === "off") return json({ error: "earnings is off" }, 409);
  const { a, res } = validate(env, body);
  if (res) return res;
  if (a.action === "regenerate" && mode !== "summarize") return json({ error: "earnings summaries are off" }, 409);
  const db = env.DB;
  const at = iso(now);
  const ev = await db.prepare(ACTION_EVENT_SQL).bind(a.event_id, a.summary_id ?? null).first();
  if (!ev) return json({ error: "unknown event" }, 404);
  const via = viaOf(who);
  const row = (over) => ({ summary: null, url: null, kind: null, value: null, note: null, cap: null, ...over });
  const insert = (r) => db.prepare(ACTION_INSERT_SQL).bind(a.event_id, r.summary, a.action, actorOf(who, via), via, at, r.url, r.kind, r.value, r.note,
    who?.request_id ? String(who.request_id).slice(0, 100) : null, r.cap, r.cap == null ? null : `${at.slice(0, 10)}T00:00:00.000Z`);
  const capped = (cap) => json({ error: `at most ${cap} a day (UTC) for an event` }, 429);

  if (a.action === "paste_url") {
    // Only a released event takes a paste: the release decides the event's state, polling and first take.
    if (!ev.release_at) return json({ error: "event not released" }, 409);
    const r = await insert(row({ url: a.url, kind: a.kind, cap: PASTES_PER_DAY })).run();
    if (Number(r?.meta?.changes) !== 1) return capped(PASTES_PER_DAY);
    return json({ action_id: r.meta.last_row_id ?? null, queued: true });
  }
  if (a.action === "mark_wrong") {
    if (ev.summary_id == null) return json({ error: "unknown summary" }, 404);
    const r = await insert(row({ summary: a.summary_id, note: a.note })).run();
    return json({ action_id: r?.meta?.last_row_id ?? null });
  }
  if (a.action === "regenerate") {
    if (!Number(ev.has_text)) return json({ error: "nothing to regenerate" }, 409);
    const r = await insert(row({ cap: REGENERATES_PER_DAY })).run();
    if (Number(r?.meta?.changes) !== 1) return capped(REGENERATES_PER_DAY);
    return json({ action_id: r.meta.last_row_id ?? null, gen: 2 + (Number(ev.regen_n) || 0) + (Number(ev.paste_n) || 0) });
  }
  // set_call_time: within the release - 2 h ... + 7 days (not yet released: the expected date's ET midnight).
  const anchor = ev.release_at ? Date.parse(ev.release_at)
    : /^\d{4}-\d{2}-\d{2}$/.test(String(ev.expected_date || "")) ? etToUtc(ev.expected_date, 0, 0) : NaN;
  if (!Number.isFinite(anchor)) return json({ error: "event has no release or expected date" }, 409);
  if (a.call_ms < anchor - CALL_BEFORE_MS || a.call_ms > anchor + CALL_AFTER_MS) {
    return json({ error: "call_at must be from 2 hours before to 7 days after the release (or the expected date)" }, 400);
  }
  const callAt = iso(a.call_ms);
  // A released event of a watch with a transcript source polls from the new time (none once its 48 hours are over; a private
  // copy asks the shared reader, by its own times).
  const repoll = ev.state === "released" && ev.transcript_source != null;
  const pollNext = !repoll ? null : env.FEED ? feedNextAt(callAt, now) : nextPollAt({ call_at: callAt }, now);
  const [r] = await db.batch([insert(row({ value: callAt })), db.prepare(CALL_TIME_SQL).bind(a.event_id, callAt, repoll ? 1 : 0, pollNext, at)]);
  return json({ action_id: r?.meta?.last_row_id ?? null, call_at: callAt, call_at_source: "owner", poll_next_at: repoll ? pollNext : ev.poll_next_at ?? null });
}
