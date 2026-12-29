// Whether a private copy still waits for what makes it work, so that its pages say so instead of what they say of a Zenith
// that runs (portal-notice.js SETUP_LINES). setupState(env, tickers) ->
//   "list"     its build holds no rubric or no company (scripts/copy/create.mjs --empty): nothing is collected or graded;
//   "sources"  its list is in, and the feed has never named a source of it;
//   null       neither, and always on the main Zenith, where nothing is read.
// idleState(env, setup) -> why no grading session has run here yet, so that no page calls the grader down or late, or names an
// hour for a grade: "list" (setup's), "grader" (no session was ever seen), or null, as on the main Zenith, with no read.
import { copyId } from "./copy-guard.js";
import { hasRubric } from "./rubric-ready.js";

// The databases that have a source: true from then on, so a running copy's pages read this once an isolate.
const fed = new WeakSet();
// The same for the databases a grading session was seen in.
const graded = new WeakSet();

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

export async function idleState(env, setup) {
  if (!copyId(env)) return null;
  if (setup === "list") return "list";
  const db = env.DB;
  if (!db || graded.has(db)) return null;
  try {
    if (!await db.prepare("SELECT 1 AS x FROM runs LIMIT 1").first()) return "grader";
    graded.add(db);
  } catch { /* unknown: the pages say what they say of any grader */ }
  return null;
}
