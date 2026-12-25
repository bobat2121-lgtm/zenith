// One results evening for two made-up analysts, from the date notice to the corrected summary, with everything each of
// them does watched from the other side (seen.changed must stay empty). Exports only.
import { COPIES, addNews, day, pushesOf, settle } from "./isolation.js";
import { CALLS_AT, CO, HOUR, MIN, RELEASE_AT, announce, auxWatchRows, coverageWatchRows, earningsPair, fullTick, goTo, gradeReleases, mainChecksIn, pasteUrl, publish, routine, rowsOf, watching, word } from "./earnings-copies-pair.js";

const eventOf = (c, subject) => rowsOf(c, "SELECT * FROM earnings_events WHERE subject = ? ORDER BY id DESC LIMIT 1", subject)[0];
export const summariesOf = (c, subject) => rowsOf(c, "SELECT s.* FROM earnings_summaries s JOIN earnings_events e ON e.id = s.event_id WHERE e.subject = ? ORDER BY s.version", subject)
  .map((s) => ({ ...s, card: JSON.parse(s.card_json) }));
export const subjectOf = (t, copy) => (CO[t][copy] === "aux" ? CO[t].entity : t);

export async function resultsEvening(built, opts) {
  const pair = await earningsPair(built, opts);
  const seen = { steps: 0, changed: [] }, notes = { alertsWhilePosting: 0, seeded: {}, graded: {}, actions: [] };
  const each = async (fn) => { for (const copy of COPIES) await watching(pair, copy, () => fn(pair[copy], copy), seen); };
  // The phone, the ordinary news and the ordinary day (grades, labels, notes, a question, a sign-in code).
  await each((c) => settle(c, pair));
  addNews(pair);
  await each((c) => day(c, pair));
  // The two watch lists: coverage seeded from the analyst's own list, auxiliary loaded by the administrator.
  await each(async (c, copy) => {
    notes.seeded[copy] = await c.call("/v1/admin/earnings", "ADMIN", { action: "watch_seed_covered" });
    await c.call("/v1/admin/earnings", "ADMIN", { action: "watch_upsert", rows: [...coverageWatchRows((await c.fetch("/v1/admin/earnings?view=watch", { token: c.env.ADMIN_TOKEN })).json), ...auxWatchRows(built, copy)] });
  });
  announce(pair);
  const answer = (c) => async () => { const was = (await pushesOf(pair, c)).length; await routine(c); notes.alertsWhilePosting += (await pushesOf(pair, c)).length - was; };
  const round = async (at) => { await mainChecksIn(pair, at); await each((c) => fullTick(c, at)); await each((c) => answer(c)()); };
  await round(RELEASE_AT - 30 * MIN);
  notes.expected = Object.fromEntries(COPIES.map((x) => [x, rowsOf(pair[x], "SELECT subject, state, expected_date FROM earnings_events")]));
  goTo(RELEASE_AT);
  publish(pair);
  for (let i = 0; i < 4; i++) await round(RELEASE_AT + i * 5 * MIN);
  // The grader reads the releases, each analyst's in its own words; the alerts go out.
  await each(async (c, copy) => { notes.graded[copy] = await gradeReleases(c); });
  // The main Zenith goes on checking in; from 90 minutes after the calls the shared reader finds their transcripts, one page after
  // the other, a few requests an hour, each for whoever follows the company.
  let at = RELEASE_AT + 20 * MIN;
  for (; at < CALLS_AT + 90 * MIN; at += 5 * MIN) await mainChecksIn(pair, at);
  const open = () => COPIES.some((x) => rowsOf(pair[x], "SELECT id FROM earnings_events WHERE subject != ? AND state = 'released'", CO.EXF.entity).length);
  for (; open(); at += 5 * MIN) { if (at > CALLS_AT + 6 * HOUR) throw new Error("the transcripts were not found"); await round(at); }
  // The Foundry call has no page on the transcript site: each analyst pastes a link of their own.
  const act = async (c, form, want = 303) => {
    const r = await c.fetch("/p/api/earnings", { cookie: c.cookie, form });
    if (r.status !== want) throw new Error(`${c.copy} ${form.action}: ${r.status} ${r.text.slice(0, 300)}`);
    notes.actions.push(`${c.copy} ${form.action}`);
  };
  await each((c, copy) => act(c, { action: "paste_url", event_id: String(eventOf(c, CO.EXF.entity).id), url: pasteUrl(copy), kind: "transcript" }));
  for (let i = 0; i < 2; i++, at += 5 * MIN) await round(at);
  // The corrections: the newest Testco, Robotics and Foundry cards marked wrong with a note, Testco written again.
  await each(async (c, copy) => {
    for (const t of ["TST", "EXR", "EXS", "EXF"]) {
      const subject = subjectOf(t, copy);
      await act(c, { action: "mark_wrong", event_id: String(eventOf(c, subject).id), summary_id: String(summariesOf(c, subject).at(-1).id), note: `A made-up correction: ${word(copy, `fix${t.toLowerCase()}`)}` });
    }
    goTo(Date.now() + 5_000);
    await act(c, { action: "regenerate", event_id: String(eventOf(c, "TST").id) });
  });
  for (let i = 0; i < 2; i++, at += 5 * MIN) await round(at);
  return { pair, seen, notes };
}
export { eventOf };
