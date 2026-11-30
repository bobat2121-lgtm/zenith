// The intake stages of the cron: one call from index.js scheduled(), right after `sec parties`.
//   triage: the hourly pass (minutes 25-29) and the daily sweep (00:40-00:44 UTC) of triage.js; TRIAGE=off
//           stops both. Outside those minutes it makes no D1 call.
// Silent: no stage calls console.log (four tests pin the cron's log order); a stage that fails warns once
// (console.warn) and never throws, so the stages after it and the daily checks still run.
import { triageTick, triageWarnOnce } from "./triage.js";

export async function intakeStages(env, { now } = {}) {
  const out = {};
  try { out.triage = await triageTick(env, { now }); } catch (e) { triageWarnOnce(env?.DB, "stage", e); }
  return out;
}
