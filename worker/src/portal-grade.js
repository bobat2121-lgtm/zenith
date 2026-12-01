// Portal: the owner's 1-100 grade on cards, shown only with OWNER_GRADES=on (portal.js passes
// deps.ownerOn === true). The zones are the ones GET /v1/scale serves (score-bands.js
// sliderZones), built here on the server, so the page reads nothing more.
// ownerScale() -> the frozen scale for portal-html.js gradeForm, or null when the zones cannot be
// built (then no grade form is drawn and the page keeps its bytes).
// gradeHelp(scale) -> "How your 1-100 grade works": the fixed note and the coverage zones.
// Imports only score-bands.js and portal-html.js (the portal import rule, S18).
import { sliderZones, SLIDER_NOTE, OWNER_LABEL_MAP } from "./score-bands.js";
import { html } from "./portal-html.js";

export function ownerScale() {
  try {
    return Object.freeze({ coverage: sliderZones("coverage"), aux: sliderZones("aux"), note: SLIDER_NOTE, labels: OWNER_LABEL_MAP });
  } catch {
    return null;
  }
}

export function gradeHelp(scale) {
  return html`<details class="ohelp"><summary>How your 1-100 grade works</summary><p>${scale.note}</p><ul>${
    scale.coverage.map((z) => html`<li>${z.label} ${z.lo}-${z.hi}: ${z.does}</li>`)}</ul></details>`;
}
