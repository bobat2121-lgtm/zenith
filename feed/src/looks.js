// When a call's transcript is looked for: fixed times counted from the call's start, so nobody has to count looks and one
// read serves every copy. Pure.
import { addDays, etParts, etToUtc, weekdayOf } from "../../worker/src/et.js";

const MIN = 60_000, HOUR = 60 * MIN, HALF = 30 * MIN;
export const halfHour = (ms) => Math.floor(ms / HALF) * HALF;

const AFTER_MIN = [90, 120, 150, 180, 210, 240, 360, 480, 600, 720, 1440, 2160, 2880];
const NOON_MIN = 12 * 60 + 30, MORNING_MIN = [570, 600, 630, 660, 690, 720, 750, 780]; // 09:30 to 13:00

// The times, oldest first. assumed: the start is only a guess, from the time of the release. A guess after 12:30 in New
// York can be a call of the next morning, so that morning is looked at too.
export function looksOf(callStart, assumed = false) {
  const start = halfHour(callStart), at = new Set(AFTER_MIN.map((m) => start + m * MIN));
  const ny = etParts(callStart);
  if (assumed && ny.hour * 60 + ny.minute > NOON_MIN) {
    let day = addDays(ny.date, 1);
    while ([0, 6].includes(weekdayOf(day))) day = addDays(day, 1);
    for (const m of MORNING_MIN) at.add(etToUtc(day, Math.floor(m / 60), m % 60));
  }
  return [...at].sort((a, b) => a - b);
}
