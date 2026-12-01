// Grounding switches, the claim banner and the grounding arm of a replay. With every switch off a claim
// answer gains no key. Integers and fixed strings only.
//
// Switches (Worker secrets, trimmed and lower-cased; unset or unknown = the default):
//   FACTS_ASK, RULES_ASK, GROUND_CHECK  off | coverage | aux | on   (default off; no replay value)
//   GROUND_HOLD                          on | off                    (default on; off turns "hold" into "note")
//   GROUND_REPLAY                        off | on                    (default off; server-only: arm reads)
// A replay claim never reads the live switches: it shows a part only when its armed replay is a grounding
// arm that lists it (variantOf, armBanner), and a grounding arm never reaches a live claim.
export const COMPONENTS = Object.freeze(["cut", "more", "raises", "facts", "rules", "check", "frame"]);
const INPUT_ORDER = ["cut", "more", "raises"], OUTPUT_ORDER = ["facts", "rules"];
const OUTPUT_SWITCH = { facts: "FACTS_ASK", rules: "RULES_ASK" };
const norm = (v) => String(v ?? "").trim().toLowerCase();

// off | coverage | aux | on, for pipeline "coverage" or "aux". Unknown = off.
export function scoped(value, pipeline) { const v = norm(value); return v === "on" || v === pipeline; }
// A server-only on/off switch (GROUND_REPLAY). Unknown = off.
export function serverOn(env, name) { return norm(env?.[name]) === "on"; }
// The banner's `check` for a pipeline: "hold", "note" (GROUND_HOLD=off) or null when GROUND_CHECK does not scope it.
export function checkMode(env, pipeline) {
  return scoped(env?.GROUND_CHECK, pipeline) ? (norm(env?.GROUND_HOLD) === "off" ? "note" : "hold") : null;
}

// Input parts are read from the answer itself: what the claim actually carries, in INPUT_ORDER.
export function inputParts(out) {
  const items = Array.isArray(out?.items) ? out.items : [];
  const p = [];
  if (items.some((i) => i && typeof i.cut === "object" && i.cut)) p.push(INPUT_ORDER[0]);
  if (items.some((i) => i?.cut?.more === 1)) p.push(INPUT_ORDER[1]);
  if (out && typeof out.owner_raises === "object" && out.owner_raises) p.push(INPUT_ORDER[2]);
  return p;
}

function banner(parts, check) {
  if (!parts.length && !check) return null;
  return { v: 1, parts, ...(check ? { check } : {}) }; // no guide, caps or min_score key
}

// Live claims: `out` itself when items are empty or nothing is in force; else a copy with `grounding` last.
export function withBanner(env, pipeline, out) {
  if (!Array.isArray(out?.items) || !out.items.length) return out;
  const parts = [...inputParts(out), ...OUTPUT_ORDER.filter((k) => scoped(env?.[OUTPUT_SWITCH[k]], pipeline))];
  const b = banner(parts, checkMode(env, pipeline));
  return b ? { ...out, grounding: b } : out;
}

// Replay claims of a grounding arm: a control arm gives null (no key); a frame arm gives { v: 1, parts: [] }.
export function armBanner(arm, out) {
  if (!arm || arm.control) return null;
  if (arm.components.includes("frame")) return { v: 1, parts: [] };
  const parts = [...inputParts(out), ...OUTPUT_ORDER.filter((k) => arm.components.includes(k))];
  return banner(parts, arm.components.includes("check") ? (arm.hold ? "hold" : "note") : null);
}

// A stored component list, or null when it is not a JSON array of distinct known components.
function readComponents(text) {
  let list;
  try { list = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(list) || list.length > COMPONENTS.length) return null;
  if (!list.every((c) => typeof c === "string" && COMPONENTS.includes(c)) || new Set(list).size !== list.length) return null;
  return list;
}

const ARM_SQL = "SELECT components, hold, control, armed_at, as_of, docs_max_id FROM replay_ground_arms WHERE replay_id = ?1";
// The grounding arm of a replay: { armed_at, as_of, docs_max_id, components, hold, control }, or null. One
// primary-key read, and none while GROUND_REPLAY is not on. Null on any error, a missing table, no row or a row
// that does not read back as written (fail closed: null serves today's bytes).
export async function variantOf(db, replayId, env) {
  if (!serverOn(env, "GROUND_REPLAY")) return null;
  if (typeof replayId !== "string" || !replayId || replayId.length > 200 || !db) return null;
  try {
    const row = await db.prepare(ARM_SQL).bind(replayId).first();
    if (!row) return null;
    const components = readComponents(row.components);
    if (!components) return null;
    const { hold, control, armed_at, as_of, docs_max_id } = row;
    if (![0, 1].includes(hold) || ![0, 1].includes(control)) return null;
    if (typeof armed_at !== "string" || typeof as_of !== "string" || !Number.isInteger(docs_max_id) || docs_max_id < 0) return null;
    if (control === 1 && components.length) return null;
    return { armed_at, as_of, docs_max_id, components, hold: hold === 1, control: control === 1 };
  } catch {
    return null;
  }
}
