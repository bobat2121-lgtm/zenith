// A short check of a running copy, over HTTP only.
//   node scripts/copy/smoke.mjs --copy=<id> --folder=<dir> [--url=<address>]
// --url: another address than copy.json's, such as a local run. Either must be on this computer or have a host that
// starts with this copy's own Worker name. It reads the tokens from secrets.local.json, sends none before /health has
// answered as this copy (else it stops there), and prints one line a check and the counts, never a token. Only its
// sign-in is a POST that can succeed (the portal counts its page views, as for anyone). The exit code is 1 when a check
// fails.
// "SEC text" fails until the owner has set the CONTACT_EMAIL secret; that is meant.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, Stop, openCopy, parseArgs, runScript, workerName } from "./common.mjs";
import { TOKENS } from "./create.mjs";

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
export function isOwnAddress(origin, copy) {
  if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)) return true;
  return new RegExp(`^https://${workerName(copy)}(?:\\.[a-z0-9-]+)+$`).test(origin);
}

// How long ago, in words: "12 minutes ago".
const agoText = (ms) => (ms < 2 * 3_600_000 ? `${Math.max(0, Math.round(ms / 60_000))} minutes ago` : `${Math.round(ms / 3_600_000)} hours ago`);

// -> { passed, failed, results: [{ name, ok, why, note }] }. note: what a passed check leaves for a person to judge.
export async function smoke({ copy, origin, secrets, manifest, tickers, fetch, now = Date.now }) {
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
    if (r.headers.get("x-zenith-copy") !== copy) return `answered as another copy, or as none: ${stopped}`;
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
    if (!tickers.length) return null; // a copy without sources takes no row in, so its time stays empty
    const last = Math.max(...["coverage", "aux"].map((k) => Date.parse(t.last_ingest_at?.[k] ?? "") || 0));
    if (now() - last < FRESH_MS) return { note: `last news taken in ${agoText(now() - last)}. Older than usual can mean that the cron stopped` };
    return last ? `no news taken in since ${new Date(last).toISOString()}` : "has never taken news in: its cron may not be set (wrangler triggers deploy)";
  });

  await check("feed", async () => {
    const f = (await (await get("/v1/ops", APP_TOKEN)).json()).feed;
    if (!f || f.error) return "its state cannot be read";
    const error = f.feed_last_error ? ` (last error: ${f.feed_last_error})` : "";
    const last = Date.parse(f.feed_last_ok_at ?? "");
    const age = Number.isFinite(last) ? (now() - last < FEED_FRESH_MS ? "" : `last answered ${agoText(now() - last)}${error}`)
      : `has never answered${error}: run feed-admit.mjs, wait two minutes and run this again`;
    // A feed that says to wait answers too, and gives nothing: only a stored page shows that this copy is fed.
    const pulled = !age && !f.feed_pulled ? "answers, and has given this copy no page yet: the feed takes test copies only at the moment (scripts/feed/deploy.mjs)" : "";
    const unknown = Number(f.sources_unknown) > 0 ? `${f.sources_unknown} followed sources are not in the running build, so their news is lost: build and deploy it` : "";
    return [age, pulled, unknown].filter(Boolean).join("; ");
  });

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
      return r.status === 200 ? pageProblems(html, tickers, main).join("; ") : `gave ${r.status}`;
    });
  }
  return done();
}

export async function main(argv, io) {
  const args = parseArgs(argv, { values: ["url"] });
  const { copy, folder, config, sources } = openCopy(args);
  const origin = String(args.url ?? config.origin ?? "").replace(/\/+$/, "");
  if (!origin) throw new Stop("no address: copy.json has no origin yet");
  if (!isOwnAddress(origin, copy)) throw new Stop(`${args.url ? "--url" : "copy.json's origin"} is not ${copy}'s address: it must be https://${workerName(copy)}.<...>, or http://localhost`);
  const read = (f) => { try { return JSON.parse(readFileSync(join(folder, f), "utf8")); } catch { throw new Stop(`${f} is missing or not valid JSON`); } };
  const secrets = read("secrets.local.json");
  if (TOKENS.some((t) => typeof secrets[t] !== "string")) throw new Stop("secrets.local.json does not hold the copy's five tokens (create.mjs adds a missing fifth)");
  const manifest = read(join("out", "manifest.json"));
  const tickers = manifest.rubric_version === "none" ? [] : [...new Set((sources ?? []).filter((r) => r.list === "covered").map((r) => r.ticker))].sort();
  const { passed, failed, results } = await smoke({ copy, origin, secrets, manifest, tickers, fetch: io.fetch });
  for (const r of results) io.log(`${r.ok ? "pass" : "FAIL"}  ${r.name}${r.why || r.note ? `: ${r.why || r.note}` : ""}`);
  io.log(`${copy}: ${passed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

await runScript(import.meta.url, main);
