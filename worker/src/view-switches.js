// Switches for what the views show. Each is a Worker secret read through code: unset, or any value
// but "off" (trimmed, any case), is the default. Pure: no import, no statement.
const off = (v) => String(v ?? "").trim().toLowerCase() === "off";
export const dupFoldOn = (env) => !off(env?.DUP_FOLD); // duplicates under their original: on unless "off"
export const fullWhyOn = (env) => !off(env?.FULL_WHY); // keep the full why: on unless "off"
export const notShownOn = (env) => !off(env?.NOT_SHOWN); // "not shown" counts: on unless "off"
// Segment filter (segments.js, portal-segment.js): ?segment= is honoured unless "off"; the chips show on a segment's
// view, and on the All view (the page with no segment) only when SEGMENT_FILTER is exactly "on" (trimmed, any case).
export const segmentFilterOn = (env) => !off(env?.SEGMENT_FILTER);
export const segmentChipsOnAll = (env) => String(env?.SEGMENT_FILTER ?? "").trim().toLowerCase() === "on";
// Latest's wide-net collapse (wide-collapse.js): wide=split / wide=low honoured on the portal's Latest query unless "off".
export const wideCollapseOn = (env) => !off(env?.WIDE_COLLAPSE);
// The line under a card's headline (card-lines.js): CARD_LINES is off (unset or anything else), write (the grader writes
// lines, nothing shows them) or on. CARD_WATCH=on adds a line's dated line where lines show.
export function cardLinesMode(env) {
  const v = String(env?.CARD_LINES ?? "").trim().toLowerCase();
  return v === "write" || v === "on" ? v : "off";
}
export const cardWatchOn = (env) => String(env?.CARD_WATCH ?? "").trim().toLowerCase() === "on";
