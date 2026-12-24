// The call transcripts' website for tests: made-up companies and calls, a clock that only moves when everybody waits, and
// the feed around them. Nothing here reaches a network. Exports only.
import { feedEnv, iso } from "./feed.js";

export const SITE = "https://stockanalysis.com";
export const MIN = 60_000, HOUR = 60 * MIN;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const said = (date) => { const [y, m, d] = date.split("-").map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };

// calls: [{ id, name = "q3-2026", label = "Earnings Call: Q3 2026", date }]
export const pathOf = (slug, c) => `/${slug.includes("/") ? "quote" : "stocks"}/${slug}/transcripts/${c.id}-${c.name ?? "q3-2026"}/`;
export const listHtml = (slug, calls) => `<html><head><title>Transcripts</title></head><body><h1>Transcripts</h1><ul>${calls.map((c) =>
  `<li><a href="${pathOf(slug, c)}" class="x">${c.label ?? "Earnings Call: Q3 2026"}</a><div>${said(c.date)}</div></li>`).join("")}</ul></body></html>`;
export const callHtml = (c, { ready = true, title = "Testco Corp. (TST) Q3 2026 Earnings Call Transcript", sentences = 40 } = {}) => {
  const turn = (who, k) => `<div class="text-lg font-bold">${who}</div>${Array.from({ length: sentences }, (_, i) =>
    `<span class="transcript-sentence x">Made-up sentence ${k}.${i} about the widgets of ${c.id}.</span>`).join(" ")}`;
  return `<html><head><title>${title}</title></head><body><h1>${c.label ?? "Earnings Call: Q3 2026"}</h1><div>${said(c.date)}</div>
<section aria-label="Full transcript">${ready ? ["Operator", "Pat Example", "Sam Sample", "Pat Example"].map(turn).join("") : ""}</section></body></html>`;
};

// A time that stands still while anybody works. run(fn): one line of work; sleep(ms) inside it lets the others go on.
export function virtualTime(start) {
  let now = start, awake = 0, n = 0;
  const timers = [];
  const next = () => {
    if (awake > 0 || !timers.length) return;
    let k = 0;
    for (let i = 1; i < timers.length; i++) if (timers[i].at < timers[k].at || (timers[i].at === timers[k].at && timers[i].n < timers[k].n)) k = i;
    const [t] = timers.splice(k, 1);
    now = Math.max(now, t.at);
    awake++;
    t.wake();
  };
  const sleep = (ms) => new Promise((wake) => { timers.push({ at: now + ms, n: n++, wake }); awake--; next(); });
  const run = (fn) => { awake++; return Promise.resolve().then(fn).finally(() => { awake--; next(); }); };
  return { clock: () => now, sleep, run, set: (at) => { now = at; } };
}

// A feed whose desk lets the copies read: started by hand and checked in with for longer than an hour, up to `now`.
export function openFeed(now, { copies = ["a00", "a99"], ...desk } = {}) {
  const env = feedEnv({ copies });
  setDesk(env, { stopped: 0, here_at: iso(now), serve_from: iso(now), ...desk });
  return env;
}
export const setDesk = (env, cols) => env.DB.db.prepare(`UPDATE desk SET ${Object.keys(cols).map((k) => `${k} = ?`).join(", ")} WHERE id = 1`).run(...Object.values(cols));
export const deskOf = (env) => ({ ...env.DB.rows("SELECT * FROM desk")[0] });
export const requestsOf = (env) => env.DB.rows("SELECT kind, at, ended_at, list FROM desk_requests ORDER BY at, id");
// Requests that lie some time back, ended when they began.
export function past(env, now, kind, minutesAgo, list = 0) {
  for (const m of [minutesAgo].flat()) env.DB.db.prepare("INSERT INTO desk_requests (at, ended_at, kind, list) VALUES (?1, ?1, ?2, ?3)").run(iso(now - m * MIN), kind, list);
}

// The largest number of times (oldest first) that lie within ms of each other; with must, only of stretches that hold one of
// those times too.
export function most(times, ms, must = null) {
  let best = 0;
  for (let i = 0, j = 0; i < times.length; i++) {
    while (j + 1 < times.length && times[j + 1] - times[i] <= ms) j++;
    if (!must || must.some((t) => t >= times[i] && t <= times[j])) best = Math.max(best, j - i + 1);
  }
  return best;
}
