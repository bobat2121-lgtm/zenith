// The intake stages of the cron: one call from index.js scheduled(), right after `sec parties`.
//   triage: the hourly pass (minutes 25-29) and the daily sweep (00:40-00:44 UTC) of triage.js; TRIAGE=off
//           stops both. Outside those minutes it makes no D1 call.
//   recall: the weekly recall check of recall-standing.js, Mondays 03:10-03:14, 04:10-04:14 and 05:10-05:14
//           UTC (the first window whose week is not done runs; a later one reads one row); RECALL_CHECK=off
//           stops it before any read or fetch. Outside those minutes it makes no D1 call and the answer has
//           no recall key.
// Silent: no stage calls console.log (four tests pin the cron's log order); a stage that fails warns once
// (console.warn) and never throws, so the stages after it and the daily checks still run.
import { triageTick, triageWarnOnce } from "./triage.js";
import { recallTick, recallWarnOnce, isRecallTick } from "./recall-standing.js";

export async function intakeStages(env, { now } = {}) {
  const out = {};
  try { out.triage = await triageTick(env, { now }); } catch (e) { triageWarnOnce(env?.DB, "stage", e); }
  if (isRecallTick(Number(now))) {
    try { out.recall = await recallTick(env, { now }); } catch (e) { recallWarnOnce(env?.DB, "stage", e); }
  }
  return out;
}
