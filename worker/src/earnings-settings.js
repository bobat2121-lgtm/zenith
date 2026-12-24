// The settings of the earnings stage that a private copy sets for itself. Unset, or anything that is not a value named here,
// is the first one: what the main Zenith does. Imports nothing.
const whole = (v, lo, hi, or) => { const s = String(v ?? "").trim(); return /^\d{1,6}$/.test(s) && Number(s) >= lo && Number(s) <= hi ? Number(s) : or; };

// EARNINGS_CARD: the card's form, "owner" or "seven_four" (seven bullets for a covered company, four for another).
export const earningsCard = (env) => (String(env?.EARNINGS_CARD ?? "").trim().toLowerCase() === "seven_four" ? "seven_four" : "owner");
// EARNINGS_MS: how long the earnings stage of one tick may run, 12000 to 120000. A copy's requests to sec.gov are 5 seconds
// apart, so it needs longer than the main Zenith to read a release and its remarks.
export const earningsMs = (env) => whole(env?.EARNINGS_MS, 12_000, 120_000, 12_000);
// EARNINGS_RETRY_MIN: how many minutes after a start that brought no card it is sent again, 1 to 1440. 0: never.
export const earningsRetryMin = (env) => whole(env?.EARNINGS_RETRY_MIN, 1, 1440, 0);
