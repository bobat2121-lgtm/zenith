// The polling lanes of a source, for every part that counts them. minutes: how often the lane polls. charge: the
// polls an hour one subscription costs, 60 divided by the minutes, with two fixed: covered_wire is always 60, and
// covered_sec is 1, its hourly backstop, because the trigger that wakes it is one shared poll nobody is charged for.
// No imports, so any bundle can take it.
const lane = (minutes, charge) => Object.freeze({ minutes, charge });
export const LANES = Object.freeze({
  covered_release: lane(2, 30),
  covered_wire: lane(1, 60),
  covered_sec: lane(2, 1),
  aux_fast: lane(2, 30),
  program: lane(15, 4),
  aux_public: lane(60, 1),
  aux_private: lane(120, 0.5),
});
export const isLane = (name) => typeof name === "string" && Object.hasOwn(LANES, name);
