// How often each lane polls (minutes) and what it charges a copy's budget (polls an hour).
// The charge is 60 divided by the minutes, with two fixed: a wire is always 60, and covered_sec is 1, its hourly
// backstop, because the trigger that wakes it is one shared poll nobody is charged for.
export const LANES = Object.freeze({
  covered_release: Object.freeze({ minutes: 2, charge: 30 }),
  covered_wire: Object.freeze({ minutes: 1, charge: 60 }),
  covered_sec: Object.freeze({ minutes: 2, charge: 1 }),
  aux_fast: Object.freeze({ minutes: 2, charge: 30 }),
  program: Object.freeze({ minutes: 15, charge: 4 }),
  aux_public: Object.freeze({ minutes: 60, charge: 1 }),
  aux_private: Object.freeze({ minutes: 120, charge: 0.5 }),
});
export const isLane = (lane) => typeof lane === "string" && Object.prototype.hasOwnProperty.call(LANES, lane);
