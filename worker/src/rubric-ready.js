// A Worker built without a rubric (scripts/build-rubric.mjs --empty, or a build that found no core)
// must refuse to grade: a claim would use up an item's attempts, and there is nothing to grade by.
// noRubric() is the 409 that index.js answers on the rubric, claim, grade and headline routes, before
// any statement, or null when this bundle holds a rubric. Nothing falls back to another rubric.
import { RUBRIC_VERSION, CORE } from "./rubric.generated.js";
import { json } from "./lib.js";

export const RUBRIC_ROUTES = new Set(["GET /v1/rubric", "POST /v1/queue/claim", "POST /v1/grades", "POST /v1/aux/claim", "POST /v1/aux/grades",
  "POST /v1/headlines/claim", "POST /v1/headlines", "POST /v1/again/claim", "POST /v1/again/grades",
  "POST /v1/last/claim", "POST /v1/last/answers"]); // "GET /v1/rubric" is every path under it (index.js routeKey)

export const hasRubric = ({ version = RUBRIC_VERSION, core = CORE } = {}) => Boolean(core) && version !== "none" && version !== "r-none";

export function noRubric() {
  return hasRubric() ? null : json({ error: "no_rubric" }, 409);
}
