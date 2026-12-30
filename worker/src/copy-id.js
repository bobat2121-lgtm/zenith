// The copy this Worker says it is, or null for the main Zenith. No database read. Apart from copy-guard.js, so a portal module
// can ask without reaching what the guard reaches.
import { BUILD_COPY_ID } from "./copy-id.generated.js";

const set = (v) => (v == null ? "" : String(v).trim());
export const copyIdOf = (env, build = BUILD_COPY_ID) => set(env?.COPY_ID) || set(build) || null;
