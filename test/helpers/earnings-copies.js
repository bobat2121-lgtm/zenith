// Two made-up copies (a00, a99) that both cover TST and write earnings summaries, each with earnings rows of its own that carry
// words only it has. The builds, Workers and feed are those of isolation.js. Nothing here reaches a network. Exports only.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtCopy } from "./copies.js";
import { COPIES, keyOf, makePair, otherOf, signIn, snapshot, changedTables, tokensOf, caught } from "./isolation.js";
import { addRow } from "./feed.js";
import { insertRow, rows, sha256 } from "./earnings-fixtures.js";
import { seedVerifyEvent, verifySummaryFor, VERIFY_TEXTS } from "./earnings-cli.js";

export { COPIES, otherOf, signIn, snapshot, changedTables, tokensOf, caught };
// Letters only: a digit in a card is a figure, and the checker would ask for its source.
export const WORD = { a00: "qzzalpha", a99: "qnnomega" };
export const w = (copy, place) => `${WORD[copy]}${place}`;
export const wordsOf = (copy, text) => [...new Set(String(text).match(new RegExp(`${WORD[copy]}[a-z]+`, "g")) ?? [])].sort();
export const OWN = { a00: "TSX", a99: "TSO" };
export const ETOK = (copy) => tokensOf(copy).EARNINGS_TOKEN;
export const EARNINGS_ON = Object.fromEntries(COPIES.map((c) => [c, { EARNINGS: "summarize" }]));

// A build of each copy; each company sheet says something only its analyst would.
export async function builds(opts = {}) {
  const built = {};
  for (const copy of COPIES) built[copy] = await oneBuild(copy, opts);
  return built;
}
export const oneBuild = (copy, { files, edit, sheetWord = "sheet", ...rest } = {}) => builtCopy(copy, { files, ...rest, edit: (dir) => {
  for (const t of ["TST", OWN[copy]]) {
    const f = join(dir, "rubric", "companies", `${t}.md`), md = readFileSync(f, "utf8");
    const out = md.replace(/(## What the stock trades on\r?\n)/, `$1\n- Made-up view ${w(copy, sheetWord)}\n`);
    if (out === md) throw new Error(`no section in ${t}`);
    writeFileSync(f, out);
  }
  appendFileSync(join(dir, "rubric", "analyst-rules.md"), `\n- A made-up rule ${w(copy, "rule")}\n`);
  edit?.(dir);
} });

const iso = (ms) => new Date(ms).toISOString();
const MIN = 60_000;
// The rows of one copy. Event 1: TST, the company both cover, with the same public release. Event 2: the copy's own
// company, whose release text holds its word. a99 only: event 3, an auxiliary name, and event 4, one more.
export function seed(c, { own = true } = {}) {
  const db = c.env.DB, now = Date.now(), t = (m) => iso(now + m * MIN), ids = {};
  const e = seedVerifyEvent(db, { releaseAt: t(-120), now: t(-120), kinds: ["release"] });
  ids.tst = e.event;
  const extra = own ? [["coverage", OWN[c.copy]]] : [];
  if (own && c.copy === "a99") extra.push(["aux", "example_kites"], ["coverage", "TSQ"]);
  for (const [pipeline, subject] of extra) {
    const watch = insertRow(db, "earnings_watch", rows.watch({ pipeline, subject, display_name: `Company ${subject}`, ticker: pipeline === "aux" ? null : subject, cik: null,
      source_keys_json: JSON.stringify([`syn_${subject.toLowerCase()}`]), aliases_json: "[]", ir_hosts_json: "[]", transcript_source: null, created_at: t(-200), updated_at: t(-200) }));
    const event = insertRow(db, "earnings_events", rows.event({ watch_id: watch, pipeline, subject, release_kind: pipeline, release_src: "ir", release_at: t(-100), ingested_at: t(-99),
      release_text_at: t(-98), call_at: t(-60), call_at_source: "release", created_at: t(-100), updated_at: t(-98) }));
    insertRow(db, "earnings_texts", rows.text({ event_id: event, pipeline, item_id: 50 + event, source: "ir", url: `https://example.com/${subject}/results`, title: `Company ${subject} results`,
      fetched_at: t(-98), body: `Company ${subject} reported results for the quarter. ${w(c.copy, "text")}` }));
    ids[subject] = event;
  }
  return ids;
}

export const card = (copy, eventId) => {
  const s = verifySummaryFor("coverage-first-take.json", eventId);
  s.bullets[5].text += ` Seen as ${w(copy, "card")}.`;
  return s;
};
export const claim = (c, token, body = {}, headers = {}) => c.fetch("/v1/earnings/claim", { token, body, headers });
export const submit = (c, token, claim_id, summary) => c.fetch("/v1/earnings/summary", { token, body: { claim_id, summary } });

// One copy's own work through its own routes: claim, card, a "mark wrong" note, a pasted link, and its pages.
export async function work(c, opts) {
  c.etok = c.env.EARNINGS_TOKEN;
  c.ids = seed(c, opts);
  c.cookie = await signIn(c);
  const got = await claim(c, c.etok, { event_id: c.ids.tst });
  if (got.status !== 200) throw new Error(`${c.copy} claim ${got.status} ${got.text.slice(0, 200)}`);
  c.claimed = got.json;
  const s = await submit(c, c.etok, c.claimed.claim_id, card(c.copy, c.ids.tst));
  if (s.status !== 200) throw new Error(`${c.copy} submit ${s.status} ${s.text.slice(0, 600)}`);
  c.summaryId = s.json.summary_id;
  const note = await c.fetch("/p/api/earnings", { cookie: c.cookie, body: { action: "mark_wrong", event_id: c.ids.tst, summary_id: c.summaryId, note: `Made-up note ${w(c.copy, "note")}` } });
  const paste = await c.fetch("/p/api/earnings", { cookie: c.cookie, body: { action: "paste_url", event_id: c.ids.tst, url: `https://example.com/${w(c.copy, "paste")}` } });
  if (note.status !== 200 || paste.status !== 200) throw new Error(`${c.copy} actions ${note.status} ${paste.status}`);
  // A text only this analyst has: what a link they pasted gave.
  const body = `Testco call notes from a private page. ${w(c.copy, "pasted")} ${VERIFY_TEXTS.find((x) => x.kind === "transcript").body}`;
  insertRow(c.env.DB, "earnings_texts", rows.text({ event_id: c.ids.tst, kind: "transcript", trust: "third_party", source: "owner_url", pipeline: null, item_id: null,
    url: `https://example.com/${w(c.copy, "paste")}`, title: "Pasted page", fetched_at: iso(Date.now()), sha256: sha256(body), body }));
  return c;
}
// The same after an ordinary day, and one full tick that also takes in the date of its own company's next results.
export async function summaryDay(c, pair) {
  await work(c, { own: false });
  await c.call("/v1/admin/earnings", "ADMIN", { action: "watch_seed_covered" });
  const own = { a00: ["samplex", "wp_json", "Samplex Systems"], a99: ["orchard_robotics", "rss", "Orchard Robotics"] }[c.copy], date = new Date(Date.now() + 12 * 24 * 60 * MIN);
  addRow(pair.feed, keyOf(c.built, own[0], own[1]), { title: `${own[2]} to Report Third Quarter 2026 Results on ${date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}` });
  await c.tick();
  await c.fetch("/p/earnings?e=1", { cookie: c.cookie });
}
export async function workingPair(built, { env = EARNINGS_ON, dbs } = {}) {
  const p = await makePair(built, { env, ...(dbs ? { dbs } : {}) });
  for (const copy of COPIES) await work(p[copy]);
  return p;
}

// Every earnings address, as [what, path, options]. n: the event asked about.
export const DOORS = (n = 1, s = 1) => [
  ["claim", "/v1/earnings/claim", { body: { event_id: n } }],
  ["claim, any event", "/v1/earnings/claim", { body: {} }],
  ["submit", "/v1/earnings/summary", { body: { claim_id: "00000000-0000-4000-8000-000000000001", summary: { event_id: n, stage: "first_take" } } }],
  ["list", "/v1/earnings", {}],
  ["one event", `/v1/earnings?view=event&e=${n}`, {}],
  ["tile", "/v1/earnings?view=tile", {}],
  ["action", "/v1/earnings/action", { body: { action: "mark_wrong", event_id: n, summary_id: s, note: "from outside" } }],
  ["administrator view", "/v1/admin/earnings", {}],
  ["administrator action", "/v1/admin/earnings", { body: { action: "watch_seed_covered" } }],
  ["calendar", "/v1/calendar", {}],
];
export const PAGES = (n = 1) => ["/p/earnings", `/p/earnings?e=${n}`, "/p/today", "/p/coverage", "/p/c/TST"];

export const shots = (p) => COPIES.map((x) => snapshot(p[x].dbs));
export const moved = (p, was) => COPIES.flatMap((x, i) => changedTables(was[i], snapshot(p[x].dbs)).map((t) => `${x} ${t}`));
