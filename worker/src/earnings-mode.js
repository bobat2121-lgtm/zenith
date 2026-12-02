// EARNINGS (Worker secret): off | detect | summarize. Unset, empty or anything else = off.
// Pure: reads only env.EARNINGS. Every earnings entry point checks it before any statement or fetch.
export const EARNINGS_MODES = Object.freeze(["off", "detect", "summarize"]);
export function earningsMode(env) {
  const v = String(env?.EARNINGS ?? "").trim().toLowerCase();
  return v === "detect" || v === "summarize" ? v : "off";
}
export const earningsOn = (env) => earningsMode(env) !== "off";
export const summarizeOn = (env) => earningsMode(env) === "summarize";
