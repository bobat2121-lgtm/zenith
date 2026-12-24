// Operations: an alarm about Zenith itself, put in words here and sent to this Zenith's phones through the phone alerts
// that exist (push.js, scope ops; the choice ops_alarm of each device). Off while the secret OPS_TOKEN is unset.
//
//   opsAlert     zenith-ops's call over the private entrypoint (ops-entry.js). It sends codes and numbers, never text: a
//                line is { copy, kind, state, n, minutes } with kind and state from the lists below. A private copy takes
//                only grading_stalled about itself, with the one step its analyst can take and no copy id; anything else is
//                null, with no reason.
//   opsWatchdog  zenith-ops itself has stopped asking: the main Zenith's full tick looks at the stamp of its last call
//                (ops-health.js) and alarms, once in each half day.
// One alarm is one push_alerts row: category ops_alarm, item_id the notice's number in zenith-ops's own database (minus the
// half day's number for the watchdog), so the same call sent twice lands once. Claims, retries and dead devices are
// push.js's. With push off, or no device that wants it, no row is written and the answer says so.
import { nowIso } from "./lib.js";
import { opsTopic, pushReady, pushTick } from "./push.js";
import { PAYLOAD_MAX_BYTES } from "./push-rules.js";
import { OPS_ALARM, opsOn } from "./push-routes.js";
import { copyGuard, copyId, COPY_ID_RE } from "./copy-guard.js";
import { OPS_SEEN, opsCaller } from "./ops-health.js";

export const ALARM_KINDS = Object.freeze(["no_answer", "cron_stopped", "grading_stalled", "list_stalled", "feed_stale", "no_sources", "sources_late", "sources_unknown", "reader_stuck", "cards_waiting"]);
// open: new. still: open for longer. more: the count rose. cleared: over.
export const ALARM_STATES = Object.freeze(["open", "still", "more", "cleared"]);
export const LINES_MAX = 200;
export const OPS_SILENT_MIN = 20;
const MIN = 60_000;
const HALF_DAY = 43_200_000;

// --- Words --------------------------------------------------------------------------------------------------------
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const span = (min) => (min < 120 ? plural(min, "minute", "minutes") : min < 2880 ? `${Math.round(min / 60)} hours` : `${Math.round(min / 1440)} days`);
// Why no transcript is read, by the number the health answer gives it (ops-health.js).
const STUCK = {
  1: "the site's terms page changed and nobody has read it yet",
  2: "your reader pauses, because the site turned it away or failed",
  3: "the site turned the analysts' reader away, so yours pauses too",
  4: "the shared count of requests only says wait, so your reader goes on alone",
  5: "the analysts' reader hears nothing from your Zenith",
  6: "the analysts' reader is stopped by hand",
};
const WORDS = {
  no_answer: ({ minutes }) => `no answer${minutes ? ` for ${span(minutes)}` : ""}`,
  cron_stopped: ({ n, minutes }) => `${n > 1 ? `${n} crons` : "a cron"} stopped${minutes ? `, last run ${span(minutes)} ago` : ""}`,
  grading_stalled: ({ n, minutes }) => `nothing graded${minutes ? ` for ${span(minutes)}` : ""}${n ? `, ${n} waiting` : ""}`,
  list_stalled: ({ n, minutes }) => `one of its two lists not graded${minutes ? ` for ${span(minutes)}` : ""}${n ? `, ${n} waiting` : ""}`,
  feed_stale: ({ minutes }) => (minutes ? `no news feed for ${span(minutes)}` : "the news feed has never answered"),
  no_sources: () => "follows no covered source",
  sources_late: ({ n }) => `${plural(n ?? 1, "covered source", "covered sources")} late`,
  sources_unknown: ({ n }) => `${plural(n ?? 1, "source", "sources")} missing from its build`,
  reader_stuck: ({ n, minutes, state }) => `transcript reading is ${state === "still" ? "still " : ""}stuck${minutes ? ` for ${span(minutes)}` : ""}${Object.hasOwn(STUCK, n ?? "") ? `: ${STUCK[n]}` : ""}`,
  cards_waiting: ({ n, minutes }) => `${plural(n ?? 1, "earnings card", "earnings cards")} not written${minutes ? ` for ${span(minutes)}` : ""}, the text is ready`,
};
const CLEARED = { no_answer: "answers again", cron_stopped: "crons run again", grading_stalled: "news is no longer stuck", list_stalled: "no list is stuck now", feed_stale: "news feed is back",
  no_sources: "follows sources again", sources_late: "sources on time again",
  sources_unknown: "no source missing", reader_stuck: "transcript reading is no longer stuck", cards_waiting: "no earnings card is late now" };
const lineText = (l) => `${l.copy ?? "Your Zenith"}: ${l.state === "cleared" ? CLEARED[l.kind] : `${l.state === "still" && l.kind !== "reader_stuck" ? "still " : ""}${WORDS[l.kind](l)}`}`;

// The notification: at most PAYLOAD_MAX_BYTES of JSON, whole lines only, with how many were left out. Open alarms first.
export function alarmPayload(id, lines, { own = false } = {}) {
  const base = { v: 2, url: "/p/alerts", tag: opsTopic(id), renotify: true };
  const over = lines.every((l) => l.state === "cleared");
  if (own) { // an analyst's own copy: the owner mends it, so there is no step for them
    return over ? { ...base, title: "Your news is no longer stuck", body: "Nothing to do." }
      : { ...base, title: "Your news is not being graded", body: `Nothing graded for ${span(lines[0].minutes ?? 80)}. The owner has been told. Nothing for you to do.` };
  }
  const texts = [...lines].sort((a, b) => (a.state === "cleared") - (b.state === "cleared")).map(lineText);
  for (let k = texts.length; ; k--) {
    const body = [...texts.slice(0, k), ...(k < texts.length ? [`and ${texts.length - k} more`] : [])].join("\n");
    const p = { ...base, title: over ? "Zenith: cleared" : "Zenith needs a look", body };
    if (k === 0 || new TextEncoder().encode(JSON.stringify(p)).length <= PAYLOAD_MAX_BYTES) return p;
  }
}

// --- Sending --------------------------------------------------------------------------------------------------------
export const ALERT_SQL = Object.freeze({
  // A device without a row for the choice has its default, on.
  device: `SELECT 1 AS n FROM push_subs s WHERE s.universe_id = 'u1' AND s.revoked_at IS NULL
    AND COALESCE((SELECT p.enabled FROM push_prefs p WHERE p.sub_id = s.id AND p.category = '${OPS_ALARM}'), 1) = 1 LIMIT 1`,
  add: `INSERT INTO push_alerts (universe_id, category, item_id, status, story_ids, payload, attempts, next_at, created_at)
    VALUES ('u1', '${OPS_ALARM}', ?1, 'pending', '[]', ?2, 0, ?3, ?3) ON CONFLICT (universe_id, category, item_id) DO NOTHING`,
  seen: "SELECT value FROM meta WHERE key = ?1",
});

async function send(env, id, payload, { now, fetchImpl }) {
  if (!(await pushReady(env))) return { sent: false, why: "push_off" };
  if (!(await env.DB.prepare(ALERT_SQL.device).first())) return { sent: false, why: "no_device" };
  const r = await env.DB.prepare(ALERT_SQL.add).bind(id, JSON.stringify(payload), nowIso(now)).run();
  const fresh = Number(r?.meta?.changes) === 1;
  // The row is written: from here the alerts' own retries have it, so a failure below is not this call's to report.
  try { await pushTick(env, {}, { now, scope: "ops", ...(fetchImpl ? { fetchImpl } : {}) }); } catch (e) { console.warn("ops alarm send failed", e?.name || "Error"); }
  return fresh ? { sent: true } : { sent: true, again: true };
}

const count = (v) => v === null || (Number.isSafeInteger(v) && v >= 0);
const goodLine = (l) => l !== null && typeof l === "object" && Object.keys(l).sort().join() === "copy,kind,minutes,n,state" && ALARM_KINDS.includes(l.kind) && ALARM_STATES.includes(l.state)
  && (l.copy === null || (typeof l.copy === "string" && COPY_ID_RE.test(l.copy))) && count(l.n) && count(l.minutes);

// alert({ token, id, lines }) -> { sent: true, again? } | { sent: false, why: "push_off" | "no_device" } | null (refused).
export async function opsAlert(env, props, args, { now = Date.now(), guard = copyGuard, fetchImpl = null } = {}) {
  try {
    const who = await opsCaller(env, props, args?.token, guard);
    if (!who) return null;
    const { id, lines } = args;
    if (!Number.isSafeInteger(id) || id < 1 || !Array.isArray(lines) || !lines.length || lines.length > LINES_MAX || !lines.every(goodLine)) return null;
    if (who.copy && !(lines.length === 1 && lines[0].kind === "grading_stalled" && lines[0].copy === who.copy)) return null;
    return await send(env, id, alarmPayload(id, lines, { own: Boolean(who.copy) }), { now, fetchImpl });
  } catch (e) {
    console.error("ops alert failed", e?.name || "Error");
    return null;
  }
}

// The main Zenith's full tick, just before its last sweep. No stamp at all: zenith-ops has never called, so nothing is
// wrong yet. Never throws.
export async function opsWatchdog(env, { now = Date.now(), fetchImpl = null } = {}) {
  if (!opsOn(env) || copyId(env)) return;
  try {
    const seen = Date.parse((await env.DB.prepare(ALERT_SQL.seen).bind(OPS_SEEN).first())?.value ?? "");
    if (!Number.isFinite(seen) || now - seen <= OPS_SILENT_MIN * MIN) return;
    const id = -Math.floor(now / HALF_DAY);
    const r = await send(env, id, { v: 2, title: "Zenith needs a look", body: `The alarm checker has been silent for ${span(Math.floor((now - seen) / MIN))}, so no other alarm can reach you.`,
      url: "/p/alerts", tag: opsTopic(id), renotify: true }, { now, fetchImpl });
    if (r.sent && !r.again) console.log("ops watchdog", JSON.stringify(r));
  } catch (e) { console.warn("ops watchdog failed", e?.name || "Error"); }
}
