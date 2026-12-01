// Phase 4 Part F (P4-F2): the score zones, read from the bundled rubric as data.
// The grader's source of truth for bands is the table in section 2 of
// rubric/core.md and rubric/auxiliary.md; this module parses that table once
// per isolate instead of keeping another copy of the numbers. The 1-100 owner
// grade slider, GET /v1/scale and the owner-grade label mapping read it.
// Imports only the rubric text (it stays inside the portal import walk).
// owner-grades.js (GET /v1/scale, the owner-grade label) reads it.
import { CORE, AUX_RUBRIC } from "./rubric.generated.js";

const ROW_RE = /^\|\s*(\d{1,3})\s*-\s*(\d{1,3})\s*\|\s*\*\*([^*|]+)\*\*\s*\|([^|]*)\|(?:([^|]*)\|)?\s*$/;
const SUBZONE_RE = /(?:^|[\s.])(\d{1,3})-(\d{1,3}) = ([^.]+)\./g;

// parseBands(md): the "## 2." section's band table, top band first, and the
// sub-zone sentence under it ("0-9 = ... . 10-39 = ... ."). Throws unless the
// table tiles 0-100 with no gap or overlap, so a rubric edit that breaks the
// scale fails the build's tests instead of shipping a wrong slider.
export function parseBands(md) {
  const text = String(md ?? "");
  const start = text.search(/^## 2\.\s/m);
  if (start < 0) throw new Error("score bands: no '## 2.' section in the rubric");
  const rest = text.slice(start);
  const next = rest.slice(3).search(/^## /m);
  const section = next < 0 ? rest : rest.slice(0, next + 3);
  const bands = [];
  const prose = [];
  for (const line of section.split(/\r?\n/)) {
    const m = ROW_RE.exec(line.trim());
    if (m) {
      const [, lo, hi, name, meaning, feed] = m;
      bands.push({
        lo: Number(lo),
        hi: Number(hi),
        band: name.trim().toLowerCase(),
        label: name.trim(),
        meaning: meaning.trim(),
        feed: feed == null ? null : feed.trim() || null,
      });
    } else if (!line.trim().startsWith("|")) prose.push(line);
  }
  if (!bands.length) throw new Error("score bands: no band rows in section 2");
  bands.sort((a, b) => b.lo - a.lo);
  if (bands[0].hi !== 100) throw new Error(`score bands: the top band ends at ${bands[0].hi}, not 100`);
  if (bands[bands.length - 1].lo !== 0) throw new Error(`score bands: the bottom band starts at ${bands[bands.length - 1].lo}, not 0`);
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    if (!(b.lo <= b.hi)) throw new Error(`score bands: ${b.band} runs ${b.lo}-${b.hi}`);
    if (!b.meaning) throw new Error(`score bands: ${b.band} has no meaning`);
    if (i > 0 && bands[i - 1].lo !== b.hi + 1) throw new Error(`score bands: gap or overlap between ${bands[i - 1].band} and ${b.band}`);
  }
  const subzones = [];
  for (const m of prose.join("\n").matchAll(SUBZONE_RE)) {
    const lo = Number(m[1]), hi = Number(m[2]);
    if (lo > hi || hi > 100) throw new Error(`score bands: sub-zone ${lo}-${hi} is not on the scale`);
    const parent = bands.find((b) => b.lo <= lo && hi <= b.hi);
    if (!parent) throw new Error(`score bands: sub-zone ${lo}-${hi} crosses a band edge`);
    subzones.push({ lo, hi, band: parent.band, meaning: m[3].trim() });
  }
  subzones.sort((a, b) => b.lo - a.lo);
  return { bands, subzones };
}

// Both tables are read fail-soft: index.js loads this module (owner-grades.js) with or without
// OWNER_GRADES, so a rubric table that does not parse must never stop the Worker from loading
// (every route and the cron). A table that does not parse is null here: the aux zones fall back
// to the coverage ones (the cut points are the same), and with no coverage table the slider's
// zones throw (GET /v1/scale answers 503) and the lines below are null; the owner-grade label
// (labelFor) does not read the rubric and keeps working. test/score-bands.test.js still fails on
// any parse error of the bundled rubric.
const softBands = (md) => { try { return parseBands(md); } catch { return null; } };
export const SCORE_BANDS = Object.freeze({ coverage: softBands(CORE), aux: softBands(AUX_RUBRIC) });

const bandsOf = (pipeline) => {
  const t = SCORE_BANDS[pipeline === "aux" && SCORE_BANDS.aux ? "aux" : "coverage"];
  if (!t) throw new Error("score bands: the rubric's band table did not parse");
  return t;
};
const bandLo = (name) => {
  const b = SCORE_BANDS.coverage?.bands.find((x) => x.band === name);
  return b ? b.lo : null;
};

// The line a card scored at or above is "necessary" output: the Digest band's
// low edge (the app's default Signal line). Tuning's line guard holds here.
// null when the rubric has no such band (test/score-bands.test.js fails then).
export const NECESSARY_LINE = bandLo("digest");
// The Lead band's low edge: an owner grade at or above it pins like a Lead.
export const LEAD_LINE = bandLo("lead");

// An owner grade is an integer 1-100.
export const isOwnerScore = (o) => Number.isInteger(o) && o >= 1 && o <= 100;

// Owner grade -> the legacy label stored beside it (feedback.label keeps its
// CHECK). Each grade lies inside its label's range (auxiliary.js LABEL_RANGE),
// only 90+ maps to high, so the legacy High pin matches the number, and only
// 70+ maps to medium, so a label raise (rank 70) never places a card below
// the owner's own number.
export const OWNER_LABEL_MAP = Object.freeze([[90, "high"], [70, "medium"], [30, "low"], [1, "noise"]]);
export function labelFor(o) {
  if (!isOwnerScore(o)) return null;
  for (const [min, label] of OWNER_LABEL_MAP) if (o >= min) return label;
  return null;
}

// The band (and sub-zone, when the rubric names one) a score falls in.
export function zoneOf(score, pipeline = "coverage") {
  const s = score;
  if (typeof s !== "number" || !Number.isFinite(s) || s < 0 || s > 100) return null;
  const { bands, subzones } = bandsOf(pipeline);
  const band = bands.find((b) => b.lo <= s && s <= b.hi);
  if (!band) return null;
  const sub = subzones.find((z) => z.lo <= s && s <= z.hi);
  return { ...band, subzone: sub ? sub.meaning : null };
}

// What a grade in each zone does to the card (code text, not rubric text).
const DOES = {
  lead: "pins in For You and reads as a Lead",
  digest: "in For You at the default Signal line",
  borderline: "below the default line, on Latest and the Company page",
  reject: "hidden from For You",
};
const DOES_DATA_PROBLEM = "wrong or broken item";

// The fixed sentence under the slider (spec 5.2), one copy for /v1/scale, the
// portal and the app. Its numbers are tune-math.js TUNE's K (as an ordinal) and MAX_STEP.card (rounded),
// and the Noise edge of OWNER_LABEL_MAP; test/tune-math.test.js asserts they agree.
// This module does not import tune-math.js (it imports only the rubric text).
export const SLIDER_NOTE =
  "A grade above Claude's moves this card up now; a grade below never moves it down " +
  "(1-29 takes it out of For You, as Noise does today). " +
  "From your third agreeing raise on a source or company, similar cards rise a few points (at most about 5 per grade).";

// The slider's segments, top first: each band from the rubric, with the
// lowest band split by its sub-zones, clipped to the slider's 1-100.
export function sliderZones(pipeline = "coverage") {
  const { bands, subzones } = bandsOf(pipeline);
  const out = [];
  for (const b of bands) {
    const subs = subzones.filter((z) => z.band === b.band);
    const covered = subs.reduce((n, z) => n + (z.hi - z.lo + 1), 0);
    const parts = subs.length && covered === b.hi - b.lo + 1 ? subs : [{ lo: b.lo, hi: b.hi, meaning: null }];
    parts.forEach((z, i) => {
      const lo = Math.max(1, z.lo);
      if (lo > z.hi) return;
      const lowest = b === bands[bands.length - 1] && i === parts.length - 1 && parts.length > 1;
      out.push({
        lo,
        hi: z.hi,
        band: b.band,
        label: b.label,
        meaning: z.meaning || b.meaning,
        does: lowest ? DOES_DATA_PROBLEM : DOES[b.band] || b.meaning,
      });
    });
  }
  return out;
}
