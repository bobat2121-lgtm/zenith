// Whether a private copy still waits for what makes it work, so that its pages say so instead of what they say of a Zenith
// that runs (portal-notice.js SETUP_LINES). setupState(env, tickers) ->
//   "list"     its build holds no rubric or no company (scripts/copy/create.mjs --empty): nothing is collected or graded;
//   "sources"  its list is in, and the feed has never named a source of it;
//   null       neither, and always on the main Zenith, where nothing is read.
import { copyId } from "./copy-guard.js";
import { hasRubric } from "./rubric-ready.js";

// The databases that have a source: true from then on, so a running copy's pages read this once an isolate.
const fed = new WeakSet();

export async function setupState(env, tickers, rubric = hasRubric()) {
  if (!copyId(env)) return null;
  if (!rubric || !tickers?.length) return "list";
  const mirror = env.NEWS;
  if (!mirror || fed.has(mirror)) return null;
  try {
    if (!await mirror.prepare("SELECT 1 AS x FROM mirror_sources WHERE status != 'removed' LIMIT 1").first()) return "sources";
    fed.add(mirror);
  } catch { /* unknown: nothing is said */ }
  return null;
}
