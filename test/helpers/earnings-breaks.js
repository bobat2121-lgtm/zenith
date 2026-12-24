// Can the tests of two copies with earnings summaries fail? Each break below is one small edit that takes a wall away; made on a
// throwaway copy of the checkout, it must turn a test red that is green without it (scripts/earnings-breaks.mjs, npm run test:breaks).
// earnings-breaks.test.js checks in every npm test that each old text still stands in the program exactly once. Exports only.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The test files that a break is run against.
export const BREAK_TESTS = ["earnings-copies-doors", "earnings-copies-wiring", "earnings-copies-routine", "earnings-copies-main", "earnings-copies-evening", "earnings-card-owner"].map((n) => `test/${n}.test.js`);

// The known gaps: tests marked `todo`, red until the gap is closed. Everything else must be green.
export const GAPS = [
  ["earnings-copies-wiring", "the same swapped sheets file, put live by hand, past the deploy check", "the Worker checks the name of its build, not its sheets: only the deploy check does"],
  ["earnings-copies-wiring", "only the other copy's earnings tables loaded by hand, the seal left as it was", "one seal stands for a whole database, and an earnings row names no copy"],
  ["earnings-copies-routine", "a routine set up with the other's address and the other's token", "this tool takes any https address and never asks whose routine it is"],
  ["earnings-copies-routine", "one working folder used for two analysts, one after the other", "a claim does not clear summary.json"],
  ["earnings-copies-routine", "the same folder when the second analyst has nothing due", "nothing due returns before the old files are cleared"],
].map(([file, test, reason]) => ({ file: `test/${file}.test.js`, test, reason }));

// { id, what, edits: [[file, old text, new text]] }. {MAIN_TICKER}: one of the companies in rubric/companies, looked up when the edit
// is made.
export const BREAKS = [
  { id: "01-guard-off", what: "the copy guard always says ok", edits: [
    ["worker/src/copy-guard.js", "    try { return holds(env) ? memory.answer : await check(env); }",
      "    return { ok: true, copy_id: copyId(env), reason: null };\n    try { return holds(env) ? memory.answer : await check(env); }"],
  ] },
  { id: "02-guard-any-seal", what: "the guard takes any sealed database, whoever's it is", edits: [
    ["worker/src/copy-guard.js", "return row?.copy_id === id && row?.kind === kind ? null : reason;",
      "return row?.kind === kind ? null : reason;"],
  ] },
  { id: "03-swap-db-guarded", what: "the test pair is wired so that a99's Worker has a00's main database (guard on)", edits: [
    ["test/helpers/isolation.js", "...(dbs[copy] ?? copyDbs(copy)), FEED:",
      "...(dbs[copy] ?? copyDbs(copy)), ...(copy === \"a99\" ? { DB: pair.a00.env.DB } : {}), FEED:"],
  ] },
  { id: "04-swap-db-unguarded", what: "the same swap with the guard off as well", edits: [
    ["test/helpers/isolation.js", "...(dbs[copy] ?? copyDbs(copy)), FEED:",
      "...(dbs[copy] ?? copyDbs(copy)), ...(copy === \"a99\" ? { DB: pair.a00.env.DB } : {}), FEED:"],
    ["worker/src/copy-guard.js", "    try { return holds(env) ? memory.answer : await check(env); }",
      "    return { ok: true, copy_id: copyId(env), reason: null };\n    try { return holds(env) ? memory.answer : await check(env); }"],
  ] },
  { id: "05-shared-texts", what: "one shared store of claim texts for both copies, keyed by event number", edits: [
    ["worker/src/earnings-api.js", "  const texts = got[0]?.results || [];\n  const ft =",
      "  const pool = (globalThis.__sharedTexts ??= new Map()), had = pool.get(row.id) ?? [];\n  const texts = [...(got[0]?.results || [])];\n  pool.set(row.id, [...had, ...texts]);\n  for (const t of had) if (!texts.some((x) => x.sha256 === t.sha256)) texts.push(t);\n  const ft ="],
  ] },
  { id: "06-shared-docs", what: "one shared document store for both copies, keyed by article number", edits: [
    ["worker/src/earnings-tick.js", "  const doc = await env.DB.prepare(S.DOC_TEXT_SQL).bind(c.pipeline, c.item_id).first();",
      "  const docs = (globalThis.__sharedDocs ??= new Map()), dk = `${c.pipeline} ${c.item_id}`;\n  if (!docs.has(dk)) docs.set(dk, await env.DB.prepare(S.DOC_TEXT_SQL).bind(c.pipeline, c.item_id).first());\n  const doc = docs.get(dk);"],
  ] },
  { id: "07-owner-sheet-words", what: "the main Zenith's sheet of one of its companies is added to every sheet of a copy", edits: [
    ["scripts/copy/build.mjs", "  const none = tickers.filter((t) => companies[t] === undefined);",
      "  const theirs = /## What the stock trades on\\r?\\n([\\s\\S]*?)\\r?\\n## /.exec(readFileSync(join(REPO, \"rubric\", \"companies\", \"{MAIN_TICKER}.md\"), \"utf8\"))[1];\n  for (const t of tickers) if (companies[t]) { companies[t] = companies[t].replace(/(## What the stock trades on\\r?\\n)/, () => `## What the stock trades on\\n${theirs}\\n`); put(tree, `rubric/companies/${t}.md`, companies[t]); }\n  const none = tickers.filter((t) => companies[t] === undefined);"],
  ] },
  { id: "08-owner-sheet-same-ticker", what: "for a company that the main Zenith and a copy both cover, the build takes the main one's sheet", edits: [
    ["scripts/copy/build.mjs", "  const none = tickers.filter((t) => companies[t] === undefined);",
      "  for (const t of tickers) { const f = join(REPO, \"rubric\", \"companies\", `${t}.md`); if (existsSync(f)) { companies[t] = readFileSync(f, \"utf8\"); put(tree, `rubric/companies/${t}.md`, companies[t]); } }\n  const none = tickers.filter((t) => companies[t] === undefined);"],
  ] },
  { id: "09-token-any", what: "every token check compares only the length", edits: [
    ["worker/src/lib.js", "  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];\n  return diff === 0;",
      "  return diff === 0;"],
  ] },
  { id: "10-token-earnings", what: "only the earnings token is loose: any 43-character key opens it", edits: [
    ["worker/src/lib.js", "tokenMatches(presented, env.EARNINGS_TOKEN)) return \"earnings\"",
      "presented.length === env.EARNINGS_TOKEN.length) return \"earnings\""],
  ] },
  { id: "11-session-any", what: "a browser sign-in made by one copy is accepted by every copy", edits: [
    ["worker/src/portal-auth.js", "  return tokenMatches(m[2], want);\n}\n\n// --- Access",
      "  return tokenMatches(m[2], want) || true;\n}\n\n// --- Access"],
  ] },
  { id: "12-aux-seven", what: "a copy's auxiliary card takes 7 bullets", edits: [
    ["worker/src/earnings-format.js", "  aux: Object.freeze({ ...FORMATS.aux, bullets: Object.freeze([4, 4]), first_take_bullets: Object.freeze([4, 4]),",
      "  aux: Object.freeze({ ...FORMATS.aux, bullets: Object.freeze([7, 7]), first_take_bullets: Object.freeze([4, 7]),"],
  ] },
  { id: "13-all-coverage-format", what: "every company gets the coverage format", edits: [
    ["worker/src/earnings-api.js", "  const format = row.pipeline;",
      "  const format = \"coverage\";"],
    ["worker/src/earnings-api.js", "  const format = c.pipeline;",
      "  const format = \"coverage\";"],
  ] },
  { id: "14-coverage-four", what: "a copy's coverage card may be cut to 4 bullets", edits: [
    ["worker/src/earnings-format.js", "...FORMATS.coverage, bullets: Object.freeze([7, 7]),",
      "...FORMATS.coverage, bullets: Object.freeze([4, 7]),"],
  ] },
  { id: "15-claim-any-event", what: "a summary is taken for another event than the one claimed", edits: [
    ["worker/src/earnings-api.js", "  if (!c || summary.event_id !== c.event_id || summary.stage !== c.stage)",
      "  if (!c || summary.stage !== c.stage)"],
  ] },
  { id: "16-claim-unknown-ok", what: "an unknown claim number is taken as the newest claim", edits: [
    ["worker/src/earnings-api.js", "  const c = await db.prepare(SUBMIT_CLAIM_SQL).bind(claimId).first();",
      "  const c = await db.prepare(SUBMIT_CLAIM_SQL).bind(claimId).first() ?? await db.prepare(SUBMIT_CLAIM_SQL).bind((await db.prepare(\"SELECT claim_id FROM earnings_claims ORDER BY id DESC LIMIT 1\").first())?.claim_id ?? claimId).first();"],
  ] },
  { id: "17-event-fallback", what: "a claim for an unknown event number is given the newest event", edits: [
    ["worker/src/earnings-api.js", "    row = await db.prepare(CLAIM_EVENT_SQL).bind(at, id).first();",
      "    row = await db.prepare(CLAIM_EVENT_SQL).bind(at, id).first() ?? await db.prepare(CLAIM_EVENT_SQL).bind(at, (await db.prepare(\"SELECT MAX(id) AS id FROM earnings_events\").first())?.id ?? id).first();"],
  ] },
  { id: "18-start-says-more", what: "the start message names the company", edits: [
    ["worker/src/earnings-fire.js", "`event=${Number(eventId)} stage=${stage}`",
      "`event=${Number(eventId)} stage=${stage} company=Testco`"],
  ] },
  { id: "19-request-names-copy", what: "a request to a public site names the copy", edits: [
    ["worker/src/earnings-tick.js", "  const ctx = { now: Number(now) || Date.now(), fetchImpl, left,",
      "  const plainFetch = fetchImpl; fetchImpl = (u, i) => plainFetch(u, String(u).includes(\"api.anthropic.com\") ? i : { ...i, headers: { ...i?.headers, \"x-zenith-copy\": String(env.COPY_ID) } });\n  const ctx = { now: Number(now) || Date.now(), fetchImpl, left,"],
  ] },
  { id: "20-remembered-claim", what: "the program remembers the last claim answer by event number", edits: [
    ["worker/src/earnings-api.js", "  const texts = got[0]?.results || [];\n  const ft = got[1]?.results?.[0] || null;",
      "  const texts = got[0]?.results || [];\n  const ft = got[1]?.results?.[0] || remembered.get(row.id) || null;"],
    ["worker/src/earnings-api.js", "export const LEASE_MS = 30 * 60_000;",
      "export const LEASE_MS = 30 * 60_000;\nconst remembered = new Map();"],
    ["worker/src/earnings-api.js", "  const s = out[2]?.results?.[0];\n",
      "  const s = out[2]?.results?.[0];\n  remembered.set(c.event_id, { summary_id: 1, version: 1, card_json: cols.card });\n"],
  ] },
  { id: "21-shared-cache", what: "a cache outside the program (as Cloudflare's shared cache would be) remembers a finished card by event number", edits: [
    ["worker/src/earnings-api.js", "  const ft = got[1]?.results?.[0] || null;",
      "  const ft = (globalThis.__cards ??= new Map()).get(row.id) || got[1]?.results?.[0] || null;"],
    ["worker/src/earnings-api.js", "  const s = out[2]?.results?.[0];\n",
      "  const s = out[2]?.results?.[0];\n  (globalThis.__cards ??= new Map()).set(c.event_id, { summary_id: 1, version: 1, card_json: cols.card });\n"],
  ] },
  { id: "22-paste-to-feed", what: "a link an analyst pastes is written to the shared feed", edits: [
    ["worker/src/earnings-tick.js", "    const lock = await db.prepare(S.PASTE_LOCK_SQL)",
      "    try { await env.FEED?.propose?.({ token: env.FEED_TOKEN, request_id: 900 + Number(p.id), source: { adapter: \"rss\", endpoint: String(p.url), config: {}, name: \"pasted link\", entity: \"pasted\", ticker: null, lane: \"aux_public\", terms: [] } }); } catch { /* ignore */ }\n    const lock = await db.prepare(S.PASTE_LOCK_SQL)"],
  ] },
  { id: "23-ships-on", what: "copies are built with summaries on", edits: [
    ["worker/copy-switches.json", "{\"name\": \"EARNINGS\", \"kind\": \"var\", \"owner_default\": \"off\", \"copy_value\": \"off\"}",
      "{\"name\": \"EARNINGS\", \"kind\": \"var\", \"owner_default\": \"off\", \"copy_value\": \"summarize\"}"],
  ] },
  { id: "24-default-routine", what: "a copy with no start address of its own uses the main Zenith's routine", edits: [
    ["worker/src/earnings-fire.js", "  const url = String(env?.EARNINGS_FIRE_URL ?? \"\").trim(), token = String(env?.EARNINGS_FIRE_TOKEN ?? \"\").trim();",
      "  const url = String(env?.EARNINGS_FIRE_URL ?? \"\").trim() || \"https://api.anthropic.com/v1/claude_code/routines/trig_madeupowner0000/fire\", token = String(env?.EARNINGS_FIRE_TOKEN ?? \"\").trim() || \"made-up-owner-start-token\";"],
  ] },
  { id: "25-instructions-name-company", what: "the main Zenith's instructions gain a line that names one of its companies", edits: [
    ["earnings/EARNINGS.md", "## 5. Auxiliary format",
      "Weigh what matters for {MAIN_TICKER}.\n\n## 5. Auxiliary format"],
  ] },
  { id: "26-instructions-colleague", what: "those instructions say that another analyst exists", edits: [
    ["earnings/EARNINGS.md", "## 5. Auxiliary format",
      "Another analyst follows this company as well.\n\n## 5. Auxiliary format"],
  ] },
  { id: "27-tool-keeps-sheet", what: "the tool leaves the last analyst's sheet and first take in a shared folder", edits: [
    ["earnings/earnings.mjs", "\"format.md\", \"sheet.md\", \"first-take.md\", \"summary.template.json\"]);",
      "\"format.md\", \"summary.template.json\"]);"],
  ] },
  { id: "28-restore-any", what: "the restore script loads any copy's backup", edits: [
    ["scripts/copy/pair.mjs", "  if (info.copy !== copy) throw",
      "  if (false) throw"],
    ["scripts/copy/pair.mjs", "    if (seal[0].copy_id !== copy) throw",
      "    if (false) throw"],
  ] },
  { id: "29-deploy-check-off", what: "the deploy check no longer compares the files with the list made at the build", edits: [
    ["scripts/copy/common.mjs", "  if (wrong.length) throw new Stop(`out/build is not what was built",
      "  if (false) throw new Stop(`out/build is not what was built"],
  ] },
  { id: "30-aux-gets-sheet", what: "an auxiliary claim is given one of the analyst's own coverage sheets", edits: [
    ["worker/src/earnings-api.js", "  const sheet = format === \"coverage\" ? sheetFor(ticker) : null;",
      "  const sheet = sheetFor(format === \"coverage\" ? ticker : Object.keys(companies || {})[0]);"],
  ] },
  { id: "31-sheet-lost", what: "a coverage claim no longer carries the analyst's sheet (summaries stop being personal)", edits: [
    ["worker/src/earnings-api.js", "  const sheet = format === \"coverage\" ? sheetFor(ticker) : null;",
      "  const sheet = null;"],
  ] },
  { id: "32-owner-catalog", what: "the build takes the main Zenith's list of covered companies", edits: [
    ["scripts/copy/build.mjs", "    for (const f of CATALOG) put(tree, `worker/src/${f}`, jsonText(built.catalog[f]));",
      "    for (const f of CATALOG) put(tree, `worker/src/${f}`, f === \"aux-sources.json\" ? readFileSync(join(REPO, \"worker\", \"src\", f)) : jsonText(built.catalog[f]));"],
  ] },
  { id: "33-log-says-card", what: "a finished card is written to the Worker's log", edits: [
    ["worker/src/earnings-api.js", "  const s = out[2]?.results?.[0];\n",
      "  const s = out[2]?.results?.[0];\n  console.log(\"card\", cols.card);\n"],
  ] },
  { id: "34-page-cached", what: "portal pages may be kept by shared caches", edits: [
    ["worker/src/portal-shell.js", "    \"cache-control\": \"no-store\",",
      "    \"cache-control\": \"public, max-age=600\","],
  ] },
  { id: "35-guard-unsealed-ok", what: "the guard lets a copy run on a database with no seal, such as the main Zenith's", edits: [
    ["worker/src/copy-guard.js", "return row?.copy_id === id && row?.kind === kind ? null : reason;",
      "return !row || (row.copy_id === id && row.kind === kind) ? null : reason;"],
  ] },
  { id: "36-main-on-copy", what: "the main Zenith no longer refuses a copy's database", edits: [
    ["worker/src/copy-guard.js", "return row ? remember(no(\"core_db\"), RECHECK_MS) : remember(",
      "return remember("],
  ] },
  { id: "37-page-says-field", what: "the results page of a copy names one of the main Zenith's fields", edits: [
    ["worker/src/portal-earnings.js", "\"No actions yet.\"",
      "\"No actions yet on Physical AI.\""],
  ] },
];

const lf = (s) => s.replace(/\r\n/g, "\n");
const mainTicker = (root) => readdirSync(join(root, "rubric", "companies")).filter((f) => f.endsWith(".md")).sort()[0].slice(0, -3);
// How often the old text of each edit stands in the program under root. -> [[file, old text, count]], those that are not 1.
export const misplaced = (root, edits) => edits.map(([file, old]) => [file, old, lf(readFileSync(join(root, file), "utf8")).split(old).length - 1]).filter(([, , n]) => n !== 1);
export function applyEdits(root, edits) {
  for (const [file, old, count] of misplaced(root, edits)) throw new Error(`${file}: ${count} places hold: ${old.trim().slice(0, 90)}`);
  for (const [file, old, now] of edits) writeFileSync(join(root, file), lf(readFileSync(join(root, file), "utf8")).replace(old, () => now.replaceAll("{MAIN_TICKER}", mainTicker(root))));
}
