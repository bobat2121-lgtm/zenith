// Switches for what the views show. Each is a Worker secret read through code: unset, or any value
// but "off" (trimmed, any case), is the default. Pure: no import, no statement.
const off = (v) => String(v ?? "").trim().toLowerCase() === "off";
export const dupFoldOn = (env) => !off(env?.DUP_FOLD); // duplicates under their original: on unless "off"
export const notShownOn = (env) => !off(env?.NOT_SHOWN); // "not shown" counts: on unless "off"
