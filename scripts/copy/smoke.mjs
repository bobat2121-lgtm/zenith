// A short check of a running copy, over HTTP only.
//   node scripts/copy/smoke.mjs --copy=<id> --folder=<dir> [--url=<address>]
// --url: another address than copy.json's, such as a local run. Either must be on this computer or have a host that
// starts with this copy's own Worker name. It reads the tokens from secrets.local.json, sends none before /health has
// answered as this copy (else it stops there), and prints one line a check and the counts, never a token. Only its
// sign-in is a POST that can succeed (the portal counts its page views, as for anyone). The exit code is 1 when a check
// fails. Of a copy that is paused (copy.json) it wants the opposite in one place: the feed must refuse it.
// Of an empty copy (create.mjs --empty: no rubric, no list) it wants that the feed was asked and refuses it or answers, and
// that each page says that the Zenith is being set up; of any other copy, that no page says so.
// Of a copy whose own address sends its pages on, or closes them (PORTAL_PUBLIC in copy.json), it checks exactly that: its
// pages then need a sign-in at the gate's address, which this script does not have.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, Stop, openCopy, parseArgs, runScript, workerName } from "./common.mjs";
import { TOKENS } from "./secrets.mjs";

// A copy pulls its feed every minute and stamps each answer, quiet ones included, so an older answer means that the
// cron, the feed or the copy's token failed.
export const FEED_FRESH_MS = 5 * 60_000;
// Ingest stamps its time only when rows arrive, so a quiet hour is no fault, and a copy whose cron never ran has none:
// the check says how old the last intake is, for a person to judge.
export const FRESH_MS = 24 * 3_600_000;
const TIMEOUT_MS = 20_000;

// The names of the main Zenith's coverage segments and its covered tickers, read from the repo when the check runs.
export function mainLabels(repo = REPO) {
  const labels = [...readFileSync(join(repo, "worker", "src", "segments.js"), "utf8").matchAll(/\[(?:PHYSICAL_AI|AI_APPS), "([^"]+)"\]/g)].map((m) => m[1]);
  const { tickers } = JSON.parse(readFileSync(join(repo, "worker", "src", "covered.json"), "utf8"));
  if (labels.length !== 2 || !tickers?.length) throw new Stop("cannot read the main Zenith's segment names and tickers");
  return { labels, tickers };
}

// What a page of a copy must not hold: a segment's name as a label of its own (a headline may hold the words), or a
// link to a company that only the main Zenith covers.
export function pageProblems(html, own, main = mainLabels()) {
  const out = [];
  const texts = new Set([...html.matchAll(/>([^<>]+)</g)].map((m) => m[1].trim()));
  for (const l of main.labels) if (texts.has(l)) out.push(`shows the label ${l}`);
  const linked = new Set([...html.matchAll(/href="[^"]*\/p\/c\/([A-Za-z0-9.%]+)/g)].map((m) => decodeURIComponent(m[1]).toUpperCase()));
  const foreign = main.tickers.filter((t) => !own.includes(t) && linked.has(t));
  if (foreign.length) out.push(`links to ${foreign.length} companies that are not the copy's`);
  return out;
}

// A token goes to this computer, or over https to a host whose first label is the copy's own Worker name.
export function isOwnAddress(origin, worker) {
  if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)) return true;
  return new RegExp(`^https://${worker}(?:\\.[a-z0-9-]+)+$`).test(origin);
}

// How long ago, in words: "12 minutes ago".
const agoText = (ms) => (ms < 2 * 3_600_000 ? `${Math.max(0, Math.round(ms / 60_000))} minutes ago` : `${Math.round(ms / 3_600_000)} hours ago`);

// -> { passed, failed, results: [{ name, ok, why, note }] }. note: what a passed check leaves for a person to judge.
// paused: copy.json's. moved: { mode, to }, its PORTAL_PUBLIC (redirect | off) and ZENITH_PUBLIC_URL, or null. early: the grader's early starts are meant to be on (GRADER_FIRE).
export async function smoke({ worker, origin, secrets, manifest, tickers, paused = false, moved = null, early = false, fetch, now = Date.now }) {
  const empty = manifest.rubric_version === "none";
  const results = [];
  const get = (path, token, init = {}) => fetch(`${origin}${path}`, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), ...init,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
  const check = async (name, fn) => {
    let why;
    try { why = (await fn()) || null; } catch (e) { why = e?.name === "TimeoutError" ? "no answer in time" : `failed (${e?.name || "Error"})`; }
    const note = why?.note ?? null;
    if (note) why = null;
    results.push({ name, ok: !why, why, note });
  };
  const done = () => { const failed = results.filter((r) => !r.ok).length; return { passed: results.length - failed, failed, results }; };
  const status = async (path, token, want) => { const r = await get(path, token); await r.arrayBuffer(); return r.status === want ? null : `${path} gave ${r.status}, not ${want}`; };
  const all = async (...checks) => (await Promise.all(checks)).filter(Boolean).join("; ");
  const { ADMIN_TOKEN, GRADER_TOKEN, APP_TOKEN, OPS_TOKEN } = secrets;

  let itself = false;
  await check("health", async () => {
    const r = await get("/health");
    const b = await r.json().catch(() => null);
    const stopped = "no token was sent and no other check was made";
    if (r.status !== 200) return `${r.status} ${b?.reason ?? ""}`.trim() + `: ${stopped}`;
    if (r.headers.get("x-zenith-copy") !== worker) return `answered as another copy, or as none: ${stopped}`;
    itself = true;
    return b?.rubric_version === manifest.rubric_version ? null : `rubric ${b?.rubric_version}, not ${manifest.rubric_version}`;
  });
  if (!itself) return done();
  await check("wrong tokens", () => all(status("/v1/stats", null, 401), status("/v1/stats", "not-a-token-of-this-copy", 401), status("/v1/stats", `${APP_TOKEN}x`, 401),
    status("/v1/stats", OPS_TOKEN, 401))); // the alarm checker's token opens no address
  await check("roles", () => all(
    status("/v1/stats", GRADER_TOKEN, 200), status("/v1/stats", APP_TOKEN, 200), status("/v1/admin/packs", ADMIN_TOKEN, 200),
    status("/v1/feed", GRADER_TOKEN, 403), status("/v1/recent", APP_TOKEN, 403), status("/v1/admin/packs", APP_TOKEN, 403), status("/v1/admin/packs", GRADER_TOKEN, 403)));
  await check("rubric and names", async () => {
    const b = await (await get("/v1/stats", APP_TOKEN)).json();
    if (b.rubric_version !== manifest.rubric_version) return `rubric ${b.rubric_version}, not ${manifest.rubric_version}`;
    return JSON.stringify(b.tickers) === JSON.stringify(tickers) ? null : "covers other companies than sources.json";
  });
  await check("SEC text", async () => ((await (await get("/v1/stats", APP_TOKEN)).json()).sec_excerpts === true ? null : "off: the CONTACT_EMAIL secret is not set"));
  await check("minute tick", async () => {
    const t = (await (await get("/v1/ops", APP_TOKEN)).json()).minute_tick;
    if (t?.mode !== "on") return "off";
    if (!tickers.length || paused) return null; // a copy that gets no news takes no row in, so its time stays empty
    const last = Math.max(...["coverage", "aux"].map((k) => Date.parse(t.last_ingest_at?.[k] ?? "") || 0));
    if (now() - last < FRESH_MS) return { note: `last news taken in ${agoText(now() - last)}. Older than usual can mean that the cron stopped` };
    return last ? `no news taken in since ${new Date(last).toISOString()}` : "has never taken news in: its cron may not be set (wrangler triggers deploy)";
  });

  await check("feed", async () => {
    const f = (await (await get("/v1/ops", APP_TOKEN)).json()).feed;
    if (!f || f.error) return "its state cannot be read";
    if (paused) {
      if (f.feed_last_ok_at) return "the feed answers a copy that is paused: news reaches it";
      return / refused$/.test(f.feed_last_error ?? "") ? null : "the copy has not asked its feed yet: its cron can take 15 minutes to start";
    }
    if (empty) {
      const fresh = (iso) => now() - (Date.parse(iso ?? "") || 0) < FEED_FRESH_MS;
      if (fresh(f.feed_last_ok_at)) return null;
      const [, at, word] = /^(\S+) (.+)$/.exec(f.feed_last_error ?? "") ?? [];
      if (word === "refused" && fresh(at)) return { note: "refuses this empty copy, as it does every copy that is not admitted. A wrong FEED_TOKEN looks the same: this says nothing of the token, and only a run after feed-admit.mjs does" };
      return at ? `the empty copy did not reach its feed (last error: ${f.feed_last_error})` : "the copy has not asked its feed yet: its cron can take 15 minutes to start";
    }
    const error = f.feed_last_error ? ` (last error: ${f.feed_last_error})` : "";
    const last = Date.parse(f.feed_last_ok_at ?? "");
    const age = Number.isFinite(last) ? (now() - last < FEED_FRESH_MS ? "" : `last answered ${agoText(now() - last)}${error}`)
      : `has never answered${error}: run feed-admit.mjs, wait two minutes and run this again`;
    // A feed that says to wait answers too, and gives nothing: only a stored page shows that this copy is fed.
    const pulled = !age && !f.feed_pulled ? "answers, and has given this copy no page yet: the feed takes test copies only at the moment (scripts/feed/deploy.mjs)" : "";
    const unknown = Number(f.sources_unknown) > 0 ? `${f.sources_unknown} followed sources are not in the running build, so their news is lost: build and deploy it` : "";
    return [age, pulled, unknown].filter(Boolean).join("; ");
  });

  await check("phone alerts", async () => ((await (await get("/v1/ops", APP_TOKEN)).json()).push?.ready === true ? null : "not ready: PUSH_ENABLED, the alert keys or their subject is missing or wrong"));
  if (early) await check("early starts", async () => {
    const g = (await (await get("/v1/ops", APP_TOKEN)).json()).grader_fire;
    return g?.mode !== "on" ? "off: GRADER_FIRE is not on" : g.secrets === "set" ? null : "GRADER_FIRE_URL or GRADER_FIRE_TOKEN is missing or wrong";
  });

  if (moved) {
    await check("old address", async () => {
      const page = await get("/p/today"), sent = await get("/p/login", null, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: "code=" });
      if (moved.mode === "off") return page.status === 404 && sent.status === 404 ? null : `PORTAL_PUBLIC is off, and /p/today gave ${page.status}`;
      const to = page.headers.get("location"), want = `${String(moved.to ?? "").replace(/\/+$/, "")}/p/today`;
      if (page.status !== 308 || to !== want) return `PORTAL_PUBLIC is redirect, and /p/today ${page.status === 308 ? "goes to another address than ZENITH_PUBLIC_URL" : `gave ${page.status}`}`;
      return sent.status === 403 ? { note: "sends its pages to the gate's address: sign in there and look" } : `a sign-in sent to the old address gave ${sent.status}, not 403`;
    });
    return done();
  }

  let cookie = null;
  await check("sign-in", async () => {
    const r = await get("/p/login", null, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: APP_TOKEN }).toString() });
    cookie = /^[^=;]+=[^;]+/.exec(r.headers.get("set-cookie") ?? "")?.[0] ?? null;
    return r.status === 303 && cookie ? null : `gave ${r.status}`;
  });
  const main = mainLabels();
  for (const path of ["/p/today", "/p/c", "/p/aux", "/p/coverage", ...(tickers.length ? [`/p/c/${encodeURIComponent(tickers[0])}`] : [])]) {
    await check(`page ${path}`, async () => {
      if (!cookie) return "not signed in";
      const r = await get(path, null, { headers: { cookie } });
      const html = await r.text();
      if (r.status !== 200) return `gave ${r.status}`;
      const says = html.includes('data-setup="list"');
      return [...pageProblems(html, tickers, main), empty && !says ? "does not say that this Zenith is being set up" : "",
        !empty && says ? "says that its list is not in" : ""].filter(Boolean).join("; ");
    });
  }
  return done();
}

const movedOf = (s) => { const mode = String(s.PORTAL_PUBLIC ?? "").trim(); return mode === "redirect" || mode === "off" ? { mode, to: s.ZENITH_PUBLIC_URL } : null; };
// smoke() of an opened copy, with what its folder holds.
export async function smokeCopy({ copy, folder, config, sources }, io, { url = null } = {}) {
  const worker = workerName(config), origin = String(url ?? config.origin ?? "").replace(/\/+$/, "");
  if (!origin) throw new Stop("no address: copy.json has no origin yet");
  if (!isOwnAddress(origin, worker)) throw new Stop(`${url ? "--url" : "copy.json's origin"} is not ${copy}'s address: it must be https://${worker}.<...>, or http://localhost`);
  const read = (f) => { try { return JSON.parse(readFileSync(join(folder, f), "utf8")); } catch { throw new Stop(`${f} is missing or not valid JSON`); } };
  const secrets = read("secrets.local.json");
  if (TOKENS.some((t) => typeof secrets[t] !== "string")) throw new Stop("secrets.local.json does not hold the copy's six tokens (create.mjs adds a missing one)");
  const manifest = read(join("out", "manifest.json"));
  const tickers = manifest.rubric_version === "none" ? [] : [...new Set((sources ?? []).filter((r) => r.list === "covered").map((r) => r.ticker))].sort();
  return smoke({ worker, origin, secrets, manifest, tickers, paused: Boolean(config.paused), moved: movedOf(config.switches), early: config.switches.GRADER_FIRE === "on", fetch: io.fetch });
}
function report({ passed, failed, results }, copy, log) {
  for (const r of results) log(`${r.ok ? "pass" : "FAIL"}  ${r.name}${r.why || r.note ? `: ${r.why || r.note}` : ""}`);
  log(`${copy}: ${passed} passed, ${failed} failed`);
}
// Asks once a minute until every check passes, and prints the last answer only. -> whether all passed. A new cron can take
// 15 minutes to start, and the first news a few more.
export async function smokeUntil(opened, io, { minutes, ask = smokeCopy }) {
  let r = await ask(opened, io);
  for (let i = 0; r.failed && i < minutes; i++) {
    if (!i) io.log(`waiting up to ${minutes} minutes for: ${r.results.filter((x) => !x.ok).map((x) => x.name).join(", ")}`);
    await io.sleep(60_000);
    r = await ask(opened, io);
  }
  report(r, opened.copy, io.log);
  return !r.failed;
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["url"] });
  const opened = openCopy(args);
  const r = await smokeCopy(opened, io, { url: args.url });
  report(r, opened.copy, io.log);
  return r.failed ? 1 : 0;
}

await runScript(import.meta.url, main);
