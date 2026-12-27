// The state vehicle authorization floor (core.md 4.2.6, auxiliary.md section 3; owner request, Dec 27 2026): an official
// state report or list change that says which companies may run driverless vehicles scores at least the floor of the
// core.md section 6 row `av_authorization`, whether or not a covered company moved. Every other floor is checked only
// when the grade flags it. This one is also checked by source: each row of the sources below is such a report, so the
// API refuses a grade under the floor, and a mark that would hide the row, whatever the grade says.
//   normalizeGrade (lib.js) and normalizeAuxGrade (auxiliary.js) call avRefusal; a claimed item carries avFloorDue.
// A rubric without the row (another analyst's copy) checks nothing here. No imports: lib.js reads this file.
export const AV_FLOOR = "av_authorization";
// news-monitor's source keys: the Texas DMV report of authorized vehicles, the California DMV permit lists and areas.
export const AV_REPORT_KEYS = Object.freeze(["txdmv_av_authorizations", "cadmv_av_permits"]);
export const isAvReport = (item) => AV_REPORT_KEYS.includes(String(item?.source_key ?? ""));

// The least score an item may get for its source, or null. floors: { id: { floor } } (parseFloors) or { id: number }.
export function avFloorOf(item, floors) {
  if (!isAvReport(item) || !floors || !Object.hasOwn(floors, AV_FLOOR)) return null;
  const def = floors[AV_FLOOR];
  return typeof def === "number" ? def : def?.floor ?? null;
}
// What a claimed item carries for it: { id, min }, or null.
export const avFloorDue = (item, floors) => {
  const min = avFloorOf(item, floors);
  return min == null ? null : { id: AV_FLOOR, min };
};

// Why a grade of such a row is refused, or null. mark: null for a scored grade, else its scoreless mark
// ("duplicate" or "covered_name"). also: the ticker of a "#TICKER" grade, which the grader may leave out.
export function avRefusal(item, floors, { score = null, mark = null, also = null, rule = "core.md 4.2.6" } = {}) {
  const min = avFloorOf(item, floors);
  if (min == null) return null;
  const what = `item ${item.id} is an official state vehicle authorization report or list change (source ${item.source_key}, ${rule})`;
  const fix = `Score it ${min} or more with floor:${AV_FLOOR}`;
  const leave = also ? `. Leave out the #${also} grade if the item does not concern ${also}, or ${also} has its own card of the same report` : "";
  if (mark === "duplicate") return `${what}, so it is never a duplicate: the statewide item and each company's card of one report are different cards, and a later report never repeats an earlier one. ${fix}${leave}.`;
  if (mark === "covered_name") return `${what}, so it is never reason:covered_name, which would hide it. ${fix}, and add names:<T> for a covered company it names as a party.`;
  if (score == null || score >= min) return null;
  return `score ${score} is below floor:${AV_FLOOR} (${min}): ${what}. ${fix}, whether or not a covered company moved: no deduction, cap or reason flag takes it lower${leave}.`;
}

// After a submit: the covered companies such a row names (its named column) that have neither a "#TICKER" grade of it
// nor their own card of the same report. Their pages would not show the report, so the grader is told. rows: the graded
// items; graded(id, ticker): whether the grade is there. Never throws: the grades are already stored.
export async function avMissingGrades(db, floors, rows, graded) {
  const out = [];
  for (const it of rows) {
    if (avFloorOf(it, floors) == null) continue;
    const missing = String(it.named ?? "").split(",").filter((t) => t && t !== it.ticker && !graded(it.id, t));
    if (!missing.length) continue;
    let cards = [];
    try {
      cards = ((await db.prepare("SELECT DISTINCT ticker FROM items WHERE source_key = ?1 AND substr(url, 1, instr(url || '#', '#') - 1) = ?2 AND id <> ?3")
        .bind(it.source_key, String(it.url ?? "").split("#")[0], it.id).all()).results || []).map((r) => r.ticker);
    } catch { /* ask for each */ }
    const left = missing.filter((t) => !cards.includes(t));
    if (left.length) out.push({ item_id: it.id, warning: `this state vehicle authorization report names ${left.join(", ")}, whose page does not show it yet: submit ${left.map((t) => `"${it.id}#${t}"`).join(", ")} too, ${AV_FLOOR} floor, whether or not that company moved` });
  }
  return out;
}
