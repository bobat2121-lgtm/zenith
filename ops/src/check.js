// One check of every Zenith this Worker is bound to: ask, judge (rules.js), keep the state, tell.
//
// Bindings (written by scripts/ops/build.mjs): Z_A00 and TOKEN_A00 for a copy a00, Z_MAIN and TOKEN_MAIN for the owner's
// Zenith, whose phones get the alarms. DB is zenith-ops-db, this Worker's own. The state is read before anyone is asked: if
// it cannot be, nobody is asked, the owner's Zenith sees no call, and its own watchdog (worker/src/ops-alert.js) alarms.
//
// A notice that the owner's Zenith could not send (push off, no device, no answer) leaves the state as it was, so the next
// check says what is still true then, under a new number. Once it is taken, the retries are that Zenith's.
// Logs hold counts, targets and fixed words only.
import { FAILS, KINDS, LISTS, due, goodAnswer, judge, judgeReader, seenWaiting, step, told } from "./rules.js";

export const CALL_MS = 15_000;
export const KEEP_NOTICES = 5_000;
const COLUMNS = ["open", "opened_at", "closed_at", "n", "minutes", "good", "bad", "opens", "told", "sends", "sent_at", "sent_n"];
export const SQL = Object.freeze({
  targets: "SELECT target, mode FROM ops_targets",
  alarms: `SELECT target, kind, reader, ${COLUMNS.join(", ")} FROM ops_alarms`,
  save: `INSERT INTO ops_alarms (target, kind, reader, ${COLUMNS.join(", ")}) VALUES (?1, ?2, ?3, ${COLUMNS.map((_, i) => `?${i + 4}`).join(", ")})
    ON CONFLICT (target, kind, reader) DO UPDATE SET ${COLUMNS.map((c) => `${c} = excluded.${c}`).join(", ")}`,
  forget: "DELETE FROM ops_alarms WHERE target = ?1",
  waits: "SELECT target, list, since FROM ops_waits",
  wait: "INSERT INTO ops_waits (target, list, since) VALUES (?1, ?2, ?3) ON CONFLICT (target, list) DO UPDATE SET since = excluded.since",
  noWait: "DELETE FROM ops_waits WHERE target = ?1 AND list = ?2",
  forgetWaits: "DELETE FROM ops_waits WHERE target = ?1",
  notice: "INSERT INTO ops_notices (at, receiver, lines, result) VALUES (?1, ?2, ?3, 'trying') RETURNING id",
  result: "UPDATE ops_notices SET result = ?2 WHERE id = ?1",
  prune: `DELETE FROM ops_notices WHERE id <= ?1 - ${KEEP_NOTICES}`,
});

// The Zeniths bound here: [{ target: "main" | "a00", copy: null | "a00", z, token }], the owner's first.
export function targetsOf(env) {
  const out = [];
  for (const name of Object.keys(env)) {
    const m = /^Z_(MAIN|A[0-9]{2})$/.exec(name);
    if (!m) continue;
    const target = m[1].toLowerCase();
    out.push({ target, copy: target === "main" ? null : target, z: env[name], token: env[`TOKEN_${m[1]}`] });
  }
  return out.sort((a, b) => (a.copy === null ? -1 : b.copy === null ? 1 : a.target < b.target ? -1 : 1));
}

const LATE = Symbol("late");
async function inTime(call, ms) {
  let timer;
  try { return await Promise.race([call(), new Promise((resolve) => { timer = setTimeout(() => resolve(LATE), ms); })]); }
  catch { return LATE; }
  finally { clearTimeout(timer); }
}
const rowsOf = (r) => r?.results || [];
const keyOf = (target, kind, reader) => `${target} ${kind} ${reader}`;

// Sends one notice. A call with no answer is made once more under the same number, which the receiver takes only once.
// -> whether it was taken.
async function tell(env, t, lines, now, callMs) {
  const id = Number((await env.DB.prepare(SQL.notice).bind(new Date(now).toISOString(), t.target, lines.length).first()).id);
  const call = () => inTime(() => t.z.alert({ token: t.token, id, lines }), callMs);
  let r = await call();
  if (r === LATE) r = await call();
  const result = r?.sent === true ? "sent" : r?.why === "push_off" || r?.why === "no_device" ? r.why : "failed";
  await env.DB.batch([env.DB.prepare(SQL.result).bind(id, result), env.DB.prepare(SQL.prune).bind(id)]);
  return result;
}

// -> what it did, as it is logged: { asked, answered, open: { <target>: { <kind>: n } }, notices: { <receiver>: result } }.
export async function check(env, { now = Date.now(), callMs = CALL_MS } = {}) {
  const [modes, alarms, waits] = await env.DB.batch([SQL.targets, SQL.alarms, SQL.waits].map((q) => env.DB.prepare(q)));
  const mode = new Map(rowsOf(modes).map((r) => [r.target, r.mode]));
  const was = new Map(rowsOf(alarms).map(({ target, kind, reader, ...s }) => [keyOf(target, kind, reader), s]));
  const waited = {};
  for (const r of rowsOf(waits)) (waited[r.target] ??= {})[r.list] = r.since;
  const targets = targetsOf(env).map((t) => ({ ...t, mode: mode.get(t.target) ?? "dry" }));
  // Every one is asked, a switched-off one too: the owner's Zenith takes the question as the sign that this Worker runs.
  const answers = await Promise.all(targets.map((t) => inTime(() => t.z.health({ token: t.token }), callMs)));

  const state = new Map(), out = { asked: targets.length, answered: 0, open: {}, notices: {} };
  const writes = [], good = targets.map((t, i) => (answers[i] !== LATE && goodAnswer(answers[i], t.copy) ? answers[i] : null));
  targets.forEach((t, i) => {
    const a = good[i];
    if (a) out.answered++;
    if (t.mode === "off") { writes.push(env.DB.prepare(SQL.forget).bind(t.target), env.DB.prepare(SQL.forgetWaits).bind(t.target)); return; }
    const seen = a ? seenWaiting(waited[t.target], a, now) : {};
    if (a) for (const l of LISTS) {
      const was = waited[t.target]?.[l] ?? null;
      if (seen[l] !== was) writes.push(seen[l] === null ? env.DB.prepare(SQL.noWait).bind(t.target, l) : env.DB.prepare(SQL.wait).bind(t.target, l, seen[l]));
    }
    const next = (kind, found, need) => {
      for (const reader of kind === "grading_stalled" && t.copy ? ["owner", "analyst"] : ["owner"]) {
        const k = keyOf(t.target, kind, reader);
        state.set(k, step(was.get(k) ?? null, found, now, need));
      }
    };
    const open = (kind) => { const s = was.get(keyOf(t.target, kind, "owner")); return s?.open ? s.opened_at : false; };
    next("no_answer", a ? null : { n: null, minutes: null }, FAILS);
    const down = state.get(keyOf(t.target, "no_answer", "owner"));
    if (down.open) down.minutes = Math.floor((now - down.opened_at) / 60_000) || null;
    const found = a && !down.open ? judge(a, now, open, seen) : {};
    for (const kind of KINDS) if (kind !== "no_answer" && kind !== "reader_stuck") next(kind, found[kind], 1);
    for (const kind of KINDS) {
      const s = state.get(keyOf(t.target, kind, "owner"));
      if (s?.open) (out.open[t.target] ??= {})[kind] = s.n;
    }
    // Who reports it is logged with each Zenith; the alarm is the owner's alone (below).
    if (t.copy && a?.earnings?.stuck) (out.open[t.target] ??= {}).reader_stuck = a.earnings.stuck.cause;
  });
  // One alarm for all who report that the transcript reader is stuck. A copy that is not "on" is only logged.
  const main = targets.find((t) => t.copy === null);
  if (main && main.mode !== "off") {
    const k = keyOf(main.target, "reader_stuck", "owner"), s = was.get(k) ?? null;
    const asked = targets.map((t, i) => ({ copy: t.copy, mode: t.mode, a: good[i] })).filter((t) => t.copy === null || t.mode === "on");
    state.set(k, step(s, judgeReader(asked, now, s?.open ? s.n : null), now));
    if (state.get(k).open) (out.open[main.target] ??= {}).reader_stuck = state.get(k).n;
  }

  // Tell: the owner's Zenith everything in one notice, a copy's own analyst only that their grading stopped.
  const say = async (receiver, reader, about) => {
    const lines = [], keys = [];
    for (const t of about) {
      if (t.mode !== "on") continue;
      for (const kind of KINDS) {
        const k = keyOf(t.target, kind, reader), s = state.get(k);
        const what = s && due(s, kind, now);
        if (what) { lines.push({ copy: t.copy, kind, state: what, n: s.n, minutes: s.minutes }); keys.push([k, what]); }
      }
    }
    if (!lines.length || !receiver) return;
    const result = await tell(env, receiver, lines, now, callMs);
    out.notices[`${receiver.target}${reader === "analyst" ? " analyst" : ""}`] = result;
    if (result === "sent") for (const [k, what] of keys) state.set(k, told(state.get(k), what, now));
  };
  // The state is kept before and after telling: a Worker stopped in between says a thing twice rather than never.
  const save = () => [...state].filter(([k, s]) => JSON.stringify(s) !== JSON.stringify(was.get(k) ?? null))
    .map(([k, s]) => { was.set(k, s); return env.DB.prepare(SQL.save).bind(...k.split(" "), ...COLUMNS.map((c) => s[c])); });
  writes.push(...save());
  if (writes.length) await env.DB.batch(writes);
  await say(main, "owner", targets);
  for (const t of targets) if (t.copy) await say(t, "analyst", [t]);
  const after = save();
  if (after.length) await env.DB.batch(after);
  console.log("ops check", JSON.stringify(out));
  return out;
}
