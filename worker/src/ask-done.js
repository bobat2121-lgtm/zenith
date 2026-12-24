// One phone alert when the search a request asked for has ended: a source is on, or no place was found. It goes to the devices that
// have any alert on (push-routes.js CATEGORIES), through the phone alerts that exist (push.js), once a request ever: one push_alerts
// row, category ask_done, item_id the request's number. The words are the page's own; no address, headline or reason is in it.
import { nowIso } from "./lib.js";
import { ASK_DONE, CATEGORIES, PUSH_DEFAULTS } from "./push-routes.js";
import { WEEK_MS } from "./ask-find.js";
import { shownNumber } from "./ask.js";

const FRESH_MS = 2 * 3_600_000; // with no device, or alerts off, for this long after the end, none is sent at all

export const DONE_SQL = Object.freeze({
  // Live and said on the page, or nothing found by a search that ended just now (the next look is a week after it).
  ended: `SELECT x.request_id, x.state, json_extract(x.answer_json, '$.nothing') AS why, EXISTS (SELECT 1 FROM ask_tested t WHERE t.request_id = x.request_id) AS tested FROM ask_extend x JOIN ask_requests r ON r.id = x.request_id WHERE r.cancelled_at IS NULL AND ((x.state = 'live' AND x.say_after <= ?1 AND x.say_after > ?2) OR (x.state = 'nothing' AND x.next_at > ?3))
      AND NOT EXISTS (SELECT 1 FROM push_alerts a WHERE a.universe_id = 'u1' AND a.category = '${ASK_DONE}' AND a.item_id = x.request_id) ORDER BY x.request_id LIMIT 20`,
  // A device without a row for a choice has its default.
  device: `SELECT 1 AS n FROM push_subs s JOIN json_each(?1) c LEFT JOIN push_prefs p ON p.sub_id = s.id AND p.category = json_extract(c.value, '$[0]')
     WHERE s.universe_id = 'u1' AND s.revoked_at IS NULL AND COALESCE(p.enabled, json_extract(c.value, '$[1]')) = 1 LIMIT 1`,
  add: `INSERT INTO push_alerts (universe_id, category, item_id, status, story_ids, payload, attempts, next_at, created_at)
    VALUES ('u1', '${ASK_DONE}', ?1, 'pending', '[]', ?2, 0, ?3, ?3) ON CONFLICT (universe_id, category, item_id) DO NOTHING`,
});
const DEFAULTS = JSON.stringify(CATEGORIES.map((c) => [c.key, PUSH_DEFAULTS[c.key]]));

// Why nothing was found: the same three answers as on the page (portal-ask.js NOTHING), and a place that the analyst had stopped.
const NOTHING = { nothing_similar: "no place with similar news was found.", needs_reader: "the places with similar news cannot be read yet.", cannot_follow: "the places with similar news cannot be followed yet.", muted: "the place with similar news is one you stopped following." };
export const whyNothing = (nothing, tested) => nothing ?? (tested ? "needs_reader" : "nothing_similar");
export function donePayload(number, id, found, nothing = null) {
  return { v: 2, title: found ? "Zenith found a source for you" : "No similar source yet", url: `/p/ask?r=${id}`, tag: `ask${id}`, renotify: true,
    body: found ? `${number}: it now follows a place with news like your article.` : `${number}: ${NOTHING[nothing] ?? NOTHING.nothing_similar} Zenith tries again every week.` };
}

// ready(): whether alerts can be sent at all (push.js pushReady, handed in by index.js).
export async function finishedAlerts(env, now, ready) {
  if (typeof ready !== "function") return 0;
  const db = env.DB, ended = (await db.prepare(DONE_SQL.ended).bind(nowIso(now), nowIso(now - FRESH_MS), nowIso(now + WEEK_MS - FRESH_MS)).all()).results || [];
  if (!ended.length || !await ready() || !await db.prepare(DONE_SQL.device).bind(DEFAULTS).first()) return 0;
  let made = 0;
  for (const x of ended) made += (await db.prepare(DONE_SQL.add).bind(x.request_id, JSON.stringify(donePayload(shownNumber(env, x.request_id), x.request_id, x.state === "live", whyNothing(x.why, x.tested))), nowIso(now)).run()).meta.changes;
  return made; // the next sweep of push.js sends them
}
