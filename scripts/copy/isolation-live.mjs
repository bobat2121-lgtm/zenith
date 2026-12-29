// Whether two running test copies keep to themselves, over HTTP only.
//   node scripts/copy/isolation-live.mjs --copy=a00 --folder=<dir> --with=a99 --with-folder=<dir> [--wait=<seconds>]
// It takes the test copies a00 and a99 and nothing else, because the grades, the labels and the notes it leaves in both
// can never be deleted. Both must be deployed, an article must have reached both, each must follow a source that the other
// does not and have an article from it, and the first needs an auxiliary article: what is not there yet is a failure, and
// nothing is written.
//
// Both addresses must be their copy's own (smoke.mjs's rule), and /health of each must answer as that copy, before any
// token is sent anywhere. Then every token of each copy is tried at every door of the other that wants one, by the
// Worker's own table of routes (ALLOW in worker/src/index.js): each answer must be 401. The shared article is graded,
// labelled and noted in each copy with a made-up word of its own, and an auxiliary one in the first copy with the same
// word. After a wait long enough for a tick of both, what each copy says about the shared article must be as before the
// other wrote, and no answer of either may hold the other's word, a source that only the other follows, or that source's
// article. Counts are printed, never a token, a title or an answer. The exit code is 1 when a check fails.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Stop, TEST_COPIES, openCopy, parseArgs, runScript, workerName } from "./common.mjs";
import { TOKENS } from "./secrets.mjs";
import { isOwnAddress } from "./smoke.mjs";
import { hookJsonImports } from "../json-import-hook.mjs";

export const WAIT_S = 150; // both copies' every-minute ticks run at least twice
const TIMEOUT_MS = 20_000;

// Every read of the API, asked of both copies (test/isolation.test.js compares the list with the Worker's routes).
// {id}: the shared article there. {word}: most of the other copy's word. {title}: the title of the other's own article.
export const READS = ["/v1/labels", "/v1/recent?ticker={ticker}", "/v1/rubric", "/v1/rubric/aux", "/v1/feed?limit=200", "/v1/stats", "/v1/brief", "/v1/calendar", "/v1/calibration",
  "/v1/company?ticker={ticker}", "/v1/registry", "/v1/entity?id=testco", "/v1/registry/copy", "/v1/aux/recent", "/v1/aux/labels", "/v1/aux/feed", "/v1/site-changes", "/v1/source-health", "/v1/outages",
  "/v1/ops", "/v1/source-prefs", "/v1/source-yield", "/v1/left-out", "/v1/near-miss", "/v1/admin/lift-preview", "/v1/scale", "/v1/tune/state", "/v1/expansion/candidates", "/v1/recs",
  "/v1/news-ops", "/v1/recall", "/v1/ledger", "/v1/replay", "/v1/replay/pack", "/v1/admin/packs", "/v1/compare", "/v1/admin/replay-ground", "/v1/rare", "/v1/search?q={word}", "/v1/search?q={title}",
  "/v1/item?kind=coverage&id={id}", "/v1/admin/raise-examples", "/v1/admin/lines", "/v1/archive", "/v1/archive?pipeline=aux", "/v1/admin/doc", "/v1/admin/trust?grade_id=1", "/v1/admin/earnings", "/v1/earnings", "/v1/ask"];
export const PAGES = ["/p/coverage", "/p/aux", "/p/today", "/p/c", "/p/c/{ticker}", "/p/competitors", "/p/industry", "/p/rare", "/p/search?q={word}", "/p/search?q={title}", "/p/brief", "/p/item?kind=coverage&id={id}",
  "/p/archive", "/p/archive?pipeline=aux", "/p/alerts", "/p/outages", "/p/ask"];

// Every door of the API that wants a token, as [method, path], from the table the Worker itself answers by.
export async function doors() {
  hookJsonImports();
  const { ALLOW } = await import("../../worker/src/index.js");
  return Object.keys(ALLOW).map((k) => k.split(" "));
}

// What a copy says about an article that only its own people and grader change. News and texts may come in meanwhile.
export function said(record) {
  const { item, now, grades, labels, history } = record;
  return JSON.stringify({ headline: item?.headline ?? null, tag: item?.headline_tag ?? null, grade: now?.current_grade_id ?? null, skip: now?.skip_reason ?? null, muted: now?.muted_source ?? null,
    grades, labels, audit: history?.audit ?? null });
}

// first, second: { copy, worker, origin, secrets, tickers, keys }, keys being the sources it follows. words: the first's, the second's. -> { passed, failed, results: [{ name, ok, why }] }.
const newWord = () => `isolation${randomBytes(6).toString("hex")}`;
export async function isolationLive({ first, second, fetch, sleep, waitMs = WAIT_S * 1000, words = [newWord(), newWord()] }) {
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
      for (const [method, path] of await doors()) {
        const ask = (token) => (method === "GET" ? get(side, path, token) : post(side, path, token, {}));
        const answers = await Promise.all(TOKENS.map(async (name) => { const r = await ask(other.secrets[name]); await r.arrayBuffer(); return r.status; }));
        taken += answers.filter((s) => s !== 401).length;
      }
      const r = await get(side, "/p/login", null, { method: "POST", headers: { origin: side.origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: other.secrets.APP_TOKEN }).toString() });
      await r.arrayBuffer();
      if (r.status === 303 || r.headers.get("set-cookie")) taken++;
      return taken ? `${taken} requests were answered` : null;
    });
  }

  // One article that both have, by its address and its source, and that covers the same company in both. Then one of each
  // copy's own, from a source that the other does not follow, and an auxiliary one of the first.
  const sides = [{ side: first, other: second, word: words[0] }, { side: second, other: first, word: words[1] }];
  await check("an article that both copies have", async () => {
    for (const s of sides) s.list = (await read(s.side, "/v1/feed?limit=200&mode=latest")).items;
    const [mine, theirs] = sides, keyOf = (i) => `${i.ticker} ${i.source_key} ${i.url}`, at = new Map(theirs.list.map((i) => [keyOf(i), i]));
    mine.shared = mine.list.find((i) => at.has(keyOf(i)));
    theirs.shared = mine.shared && at.get(keyOf(mine.shared));
    return mine.shared ? null : "none yet: wait until a source that both follow has news";
  });
  let ready = Boolean(sides[0].shared);
  for (const s of sides) {
    s.alone = s.side.keys.filter((k) => !s.other.keys.includes(k));
    ready = (await check(`${s.side.copy} has an article from a source that ${s.other.copy} does not follow`, async () => {
      const aux = (await read(s.side, "/v1/aux/recent")).items;
      s.aux = aux[0] ?? null;
      s.own = [...s.list ?? [], ...aux].find((i) => s.alone.includes(i.source_key));
      return s.own ? null : s.alone.length ? "none yet: wait until such a source has news" : "it follows no such source: give it one in sources.json";
    })) && ready;
  }
  ready = (await check(`${first.copy} has an auxiliary article`, async () => (sides[0].aux ? null : "none yet"))) && ready;
  if (!ready) return done();

  const record = (side, id, kind = "coverage") => read(side, `/v1/item?kind=${kind}&id=${id}`);
  // A grade, a label and a note with the word. -> what went wrong, or null.
  const write = async (side, word, i, kind) => {
    const aux = kind === "aux", at = aux ? "/v1/aux" : "/v1";
    const grade = { item_id: i.item_id, score: 41, read_source: false, confidence: 0.3, flags: ["reason:insufficient_evidence"], why: `A made-up reason of the isolation check: ${word}.`,
      headline: `Isolation check of a test copy, ${word}`, tag: "News", ...(aux ? { entity: i.entity, band: "borderline", reads_through: [] } : { ticker: i.ticker }) };
    const g = await post(side, `${at}/grades`, side.secrets.ADMIN_TOKEN, { run_id: `${word}-run`, model: "isolation-check", grades: [grade] });
    const grades = await g.json().catch(() => null);
    if (g.status !== 200 || grades?.rejected?.length || (await record(side, i.item_id, kind)).now?.current_grade_id == null) return `the ${kind} grade was not taken (${g.status})`;
    const l = await post(side, `${at}/feedback`, side.secrets.APP_TOKEN, { item_id: i.item_id, label: "too_low", note: `A made-up note of the isolation check: ${word}` });
    await l.arrayBuffer();
    if (l.status !== 200) return `the ${kind} label was not taken (${l.status})`;
    const text = JSON.stringify(await record(side, i.item_id, kind));
    return text.split(word).length > 3 ? null : "the word is not in its own answer, so the search of the other copy would prove nothing";
  };
  const saidOf = async (s) => said(await record(s.side, s.shared.item_id));
  const changed = new Set();
  let wrote = true;
  for (const [n, s] of sides.entries()) {
    const o = sides[1 - n];
    wrote = wrote && await check(`${s.side.copy} grades, labels and notes it${n ? "" : ", and an auxiliary one"}`, async () => {
      const before = await saidOf(o);
      const why = await write(s.side, s.word, s.shared, "coverage") || (n ? null : await write(s.side, s.word, s.aux, "aux"));
      if (await saidOf(o) !== before) changed.add(o);
      return why;
    });
  }
  if (!wrote) return done();
  for (const s of sides) s.before = await saidOf(s);
  await sleep(waitMs);
  for (const s of sides) await check(`${s.side.copy} says the same about it`, async () => (changed.has(s) || await saidOf(s) !== s.before ? "its grades, labels or history changed" : null));

  for (const [n, s] of sides.entries()) {
    const o = sides[1 - n], out = { word: 0, own: 0, failed: 0 };
    const looked = await check(`${s.side.copy} answers every read`, async () => {
      const r = await get(s.side, "/p/login", null, { method: "POST", headers: { origin: s.side.origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: s.side.secrets.APP_TOKEN }).toString() });
      const cookie = /^[^=;]+=[^;]+/.exec(r.headers.get("set-cookie") ?? "")?.[0];
      if (!cookie) return "not signed in";
      // A search page prints the words it was asked for, so the searches ask for part of the word, and the article is
      // known by its address.
      const fill = (p) => p.replace("{id}", s.shared.item_id).replace("{ticker}", encodeURIComponent(s.shared.ticker)).replace("{word}", o.word.slice(0, -4)).replace("{title}", encodeURIComponent(o.own.title.slice(0, 60)));
      const theirs = [...o.alone, o.own.url, o.own.url.replaceAll("&", "&amp;")];
      for (const p of [...READS, ...PAGES]) {
        const a = await (p.startsWith("/p/") ? get(s.side, fill(p), null, { headers: { cookie } }) : get(s.side, fill(p), s.side.secrets.ADMIN_TOKEN));
        const text = await a.text();
        if (text.includes(o.word)) out.word++;
        if (theirs.some((t) => text.includes(t))) out.own++;
        if (a.status >= 500) out.failed++;
      }
      return out.failed ? `${out.failed} answers failed` : null;
    });
    const none = (count) => async () => (count ? `${count} answers do` : looked ? null : "not every answer was there to search");
    await check(`no answer of ${s.side.copy} holds the word of ${o.side.copy}`, none(out.word));
    await check(`no answer of ${s.side.copy} holds a source or an article that only ${o.side.copy} has`, none(out.own));
  }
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
    let keys;
    try { keys = JSON.parse(readFileSync(join(c.folder, "out", "subscriptions.json"), "utf8")).map((s) => s.source_key); } catch { throw new Stop(`${copy}: out/subscriptions.json is missing or not valid JSON (gen-sources.mjs)`); }
    return { copy, worker, origin, secrets, keys, tickers: [...new Set((c.sources ?? []).filter((r) => r.list === "covered").map((r) => r.ticker))].sort() };
  };
  const first = side(args.copy, args.folder), second = side(args.with, args["with-folder"]);
  const { passed, failed, results } = await isolationLive({ first, second, fetch: io.fetch, sleep: io.sleep, waitMs: wait * 1000 });
  for (const r of results) io.log(`${r.ok ? "pass" : "FAIL"}  ${r.name}${r.why ? `: ${r.why}` : ""}`);
  io.log(`${passed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

await runScript(import.meta.url, main);
