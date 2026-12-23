// Whether two running test copies keep to themselves, over HTTP only.
//   node scripts/copy/isolation-live.mjs --copy=a00 --folder=<dir> --with=a99 --with-folder=<dir> [--wait=<seconds>]
// It takes the test copies a00 and a99 and nothing else, because the grade, the label and the note it leaves in the first
// one can never be deleted. Both must be deployed, and an article must have reached both: none yet is a failure.
//
// Both addresses must be their copy's own (smoke.mjs's rule), and /health of each must answer as that copy, before any
// token is sent anywhere. Then every token of each copy is tried on the other; one shared article is graded, labelled and
// noted in the first copy with a made-up word; after a wait long enough for a tick of both, what the second copy says
// about that article must be as before, and the word must be in none of its answers. Counts are printed, never a token, a
// title or an answer. The exit code is 1 when a check fails.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Stop, openCopy, parseArgs, runScript, workerName } from "./common.mjs";
import { TOKENS } from "./secrets.mjs";
import { isOwnAddress } from "./smoke.mjs";

export const TEST_COPIES = ["a00", "a99"];
export const WAIT_S = 150; // both copies' every-minute ticks run at least twice
const TIMEOUT_MS = 20_000;

// Every read of the API, asked of the second copy (test/isolation.test.js compares the list with the Worker's routes).
// {id}: the shared article there. {grade}: 1.
export const READS = ["/v1/labels", "/v1/recent?ticker={ticker}", "/v1/rubric", "/v1/rubric/aux", "/v1/feed?limit=200", "/v1/stats", "/v1/brief", "/v1/calendar", "/v1/calibration",
  "/v1/company?ticker={ticker}", "/v1/registry", "/v1/entity?id=testco", "/v1/registry/copy", "/v1/aux/recent", "/v1/aux/labels", "/v1/aux/feed", "/v1/site-changes", "/v1/source-health",
  "/v1/ops", "/v1/source-prefs", "/v1/source-yield", "/v1/left-out", "/v1/near-miss", "/v1/admin/lift-preview", "/v1/scale", "/v1/tune/state", "/v1/expansion/candidates", "/v1/recs",
  "/v1/news-ops", "/v1/recall", "/v1/ledger", "/v1/replay", "/v1/replay/pack", "/v1/admin/packs", "/v1/compare", "/v1/admin/replay-ground", "/v1/rare", "/v1/search?q={word}",
  "/v1/item?kind=coverage&id={id}", "/v1/admin/raise-examples", "/v1/archive", "/v1/admin/doc", "/v1/admin/trust?grade_id=1", "/v1/admin/earnings", "/v1/earnings", "/v1/ask"];
export const PAGES = ["/p/coverage", "/p/aux", "/p/today", "/p/c", "/p/c/{ticker}", "/p/competitors", "/p/industry", "/p/rare", "/p/search?q={word}", "/p/brief", "/p/item?kind=coverage&id={id}",
  "/p/archive", "/p/alerts", "/p/ask"];

// What a copy says about an article that only its own people and grader change. News and texts may come in meanwhile.
export function said(record) {
  const { item, now, grades, labels, history } = record;
  return JSON.stringify({ headline: item?.headline ?? null, tag: item?.headline_tag ?? null, grade: now?.current_grade_id ?? null, skip: now?.skip_reason ?? null, muted: now?.muted_source ?? null,
    grades, labels, audit: history?.audit ?? null });
}

// first, second: { copy, worker, origin, secrets, tickers }. -> { passed, failed, results: [{ name, ok, why }] }.
export async function isolationLive({ first, second, fetch, sleep, waitMs = WAIT_S * 1000, word = `isolation${randomBytes(6).toString("hex")}` }) {
  const results = [];
  const check = async (name, fn) => {
    let why;
    try { why = (await fn()) || null; } catch (e) { why = e?.name === "TimeoutError" ? "no answer in time" : `failed (${e?.name || "Error"})`; }
    results.push({ name, ok: !why, why });
    return !why;
  };
  const done = () => { const failed = results.filter((r) => !r.ok).length; return { passed: results.length - failed, failed, results }; };
  const get = (side, path, token, init = {}) => fetch(`${side.origin}${path}`, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), ...init,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
  const post = (side, path, token, body) => get(side, path, token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const read = async (side, path) => { const r = await get(side, path, side.secrets.ADMIN_TOKEN); if (r.status !== 200) throw new Error("not read"); return r.json(); };

  let both = true;
  for (const side of [first, second]) {
    both = (await check(`${side.copy} answers as itself`, async () => {
      const r = await get(side, "/health");
      await r.arrayBuffer();
      return r.status === 200 && r.headers.get("x-zenith-copy") === side.worker ? null : `${r.status}: no token was sent to either copy and no other check was made`;
    })) && both;
  }
  if (!both) return done();

  for (const side of [first, second]) {
    await check(`${side.copy} covers its own companies`, async () => {
      const { tickers } = await read(side, "/v1/stats");
      return JSON.stringify(tickers) === JSON.stringify(side.tickers) ? null : "covers other companies than its sources.json";
    });
  }
  for (const [side, other] of [[first, second], [second, first]]) {
    await check(`${side.copy} refuses every token of ${other.copy}`, async () => {
      let taken = 0;
      for (const name of TOKENS) {
        for (const path of ["/v1/stats", "/v1/feed", "/v1/admin/packs"]) { const r = await get(side, path, other.secrets[name]); await r.arrayBuffer(); if (r.status !== 401) taken++; }
      }
      const r = await get(side, "/p/login", null, { method: "POST", headers: { origin: side.origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: other.secrets.APP_TOKEN }).toString() });
      await r.arrayBuffer();
      if (r.status === 303 || r.headers.get("set-cookie")) taken++;
      return taken ? `${taken} requests were answered` : null;
    });
  }

  // One article that both have, by its address and its source, and that covers the same company in both.
  let here = null, there = null;
  await check("an article that both copies have", async () => {
    const lists = [];
    for (const side of [first, second]) lists.push((await read(side, "/v1/feed?limit=200&mode=latest")).items);
    const at = new Map(lists[1].map((i) => [`${i.ticker} ${i.source_key} ${i.url}`, i]));
    here = lists[0].find((i) => at.has(`${i.ticker} ${i.source_key} ${i.url}`)) ?? null;
    there = here && at.get(`${here.ticker} ${here.source_key} ${here.url}`);
    return here ? null : "none yet: wait until a source that both follow has news";
  });
  if (!here) return done();
  const record = (side, i) => read(side, `/v1/item?kind=coverage&id=${i.item_id}`);
  let before = null;
  await check(`${second.copy} is read before`, async () => { before = said(await record(second, there)); return null; });
  const wrote = await check(`${first.copy} grades, labels and notes it`, async () => {
    const run_id = `${word}-run`;
    const g = await post(first, "/v1/grades", first.secrets.ADMIN_TOKEN, { run_id, model: "isolation-check", grades: [{ item_id: here.item_id, ticker: here.ticker, score: 41, read_source: false, confidence: 0.3,
      flags: ["reason:insufficient_evidence"], why: `A made-up reason of the isolation check: ${word}.`, headline: `Isolation check of a test copy, ${word}`, tag: "News" }] });
    const grades = await g.json().catch(() => null);
    if (g.status !== 200 || grades?.rejected?.length || (await record(first, here)).now?.current_grade_id == null) return `the grade was not taken (${g.status})`;
    const l = await post(first, "/v1/feedback", first.secrets.APP_TOKEN, { item_id: here.item_id, label: "too_low", note: `A made-up note of the isolation check: ${word}` });
    await l.arrayBuffer();
    if (l.status !== 200) return `the label was not taken (${l.status})`;
    const text = JSON.stringify(await record(first, here));
    return text.split(word).length > 3 ? null : "the word is not in its own answer, so the search of the other copy would prove nothing";
  });
  if (!wrote || before === null) return done();
  await sleep(waitMs);
  await check(`${second.copy} says the same about it`, async () => (said(await record(second, there)) === before ? null : "its grades, labels or history changed"));
  await check(`no answer of ${second.copy} holds the word`, async () => {
    const r = await get(second, "/p/login", null, { method: "POST", headers: { origin: second.origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: second.secrets.APP_TOKEN }).toString() });
    const cookie = /^[^=;]+=[^;]+/.exec(r.headers.get("set-cookie") ?? "")?.[0];
    if (!cookie) return "not signed in";
    // A search page prints the word it was asked for, so the searches ask for half of it.
    const fill = (p) => p.replace("{id}", there.item_id).replace("{ticker}", encodeURIComponent(there.ticker)).replace("{word}", word.slice(0, -4));
    let held = 0, failed = 0;
    for (const p of [...READS, ...PAGES]) {
      const a = await (p.startsWith("/p/") ? get(second, fill(p), null, { headers: { cookie } }) : get(second, fill(p), second.secrets.ADMIN_TOKEN));
      if ((await a.text()).includes(word)) held++;
      if (a.status >= 500) failed++;
    }
    return held ? `${held} answers do` : failed ? `${failed} answers failed` : null;
  });
  return done();
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["with", "with-folder", "wait"] });
  const pair = [args.copy, args.with];
  if (pair.length !== 2 || [...pair].sort().join() !== TEST_COPIES.join()) throw new Stop(`this takes the test copies ${TEST_COPIES.join(" and ")} only: what it writes can never be deleted`);
  const wait = args.wait === undefined ? WAIT_S : Number(args.wait);
  if (!Number.isInteger(wait) || wait < 60 || wait > 3600) throw new Stop("--wait must be 60 to 3600 seconds");
  const side = (copy, folder) => {
    const c = openCopy({ copy, folder }), worker = workerName(c.config), origin = String(c.config.origin ?? "").replace(/\/+$/, "");
    if (!origin) throw new Stop(`${copy}: no address: copy.json has no origin yet`);
    if (!isOwnAddress(origin, worker)) throw new Stop(`${copy}: copy.json's origin is not its own address: it must be https://${worker}.<...>`);
    let secrets;
    try { secrets = JSON.parse(readFileSync(join(c.folder, "secrets.local.json"), "utf8")); } catch { throw new Stop(`${copy}: secrets.local.json is missing or not valid JSON`); }
    if (TOKENS.some((t) => typeof secrets[t] !== "string")) throw new Stop(`${copy}: secrets.local.json does not hold the copy's tokens`);
    return { copy, worker, origin, secrets, tickers: [...new Set((c.sources ?? []).filter((r) => r.list === "covered").map((r) => r.ticker))].sort() };
  };
  const first = side(args.copy, args.folder), second = side(args.with, args["with-folder"]);
  const { passed, failed, results } = await isolationLive({ first, second, fetch: io.fetch, sleep: io.sleep, waitMs: wait * 1000 });
  for (const r of results) io.log(`${r.ok ? "pass" : "FAIL"}  ${r.name}${r.why ? `: ${r.why}` : ""}`);
  io.log(`${passed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

await runScript(import.meta.url, main);
