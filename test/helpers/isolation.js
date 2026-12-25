// Two made-up private copies that cover one company between them (TST), running side by side on one feed and one pool:
// the Workers of two real builds, the real feed, the real schemas. Everything a person or a grader can write goes in
// through a route and holds a word of its own, so a word seen on the other side names what crossed. Exports only.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WORKERS, builtCopy, copyDbs, loadBuilt, varsOf } from "./copies.js";
import { addRow, feedEnv, seedAt, sha, subscribe } from "./feed.js";
import { pull } from "../../feed/src/pull.js";
import { propose } from "../../feed/src/propose.js";
import { test as readOnce } from "../../feed/src/read-once.js";
import { change } from "../../feed/src/change.js";
import { done, slot, transcript } from "../../feed/src/transcripts.js";
import { registry } from "../stubs/pool.js";

export const COPIES = ["a00", "a99"];
export const otherOf = (copy) => (copy === "a00" ? "a99" : "a00");
export const originOf = (copy) => `https://${WORKERS[copy]}.example.workers.dev`;
const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

// --- The words ----------------------------------------------------------------------------------------------------
// One word for each copy and each place something can be written.
export const PLACES = ["rubric", "reason", "headline", "auxreason", "auxheadline", "label", "auxlabel", "mute", "request", "source", "run"];
export const mark = (copy, place) => `mk${copy}${place}`;
export const marksIn = (copy, text) => [...new Set(String(text).match(new RegExp(`mk${copy}[a-z]+`, "g")) ?? [])].sort();

// --- Tokens, all different --------------------------------------------------------------------------------------------
export const TOKEN_NAMES = ["ADMIN_TOKEN", "GRADER_TOKEN", "APP_TOKEN", "FEED_TOKEN", "OPS_TOKEN", "EARNINGS_TOKEN"];
export const tokensOf = (copy) => Object.fromEntries(TOKEN_NAMES.map((n) => [n, `made-up-${copy}-${n.toLowerCase().replace("_", "-")}`.padEnd(43, copy.at(-1))]));

// --- A phone that reads what it is sent ----------------------------------------------------------------------------------
const subtle = crypto.subtle, enc = new TextEncoder();
const b64uEncode = (bytes) => Buffer.from(bytes).toString("base64url");
export async function vapidKeys() {
  const kp = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { VAPID_PUBLIC_KEY: b64uEncode(await subtle.exportKey("raw", kp.publicKey)), VAPID_PRIVATE_KEY: (await subtle.exportKey("jwk", kp.privateKey)).d,
    VAPID_SUBJECT: "https://zenith.example.com/" };
}
export async function phone(name) {
  const kp = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", kp.publicKey)), secret = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (salt, ikm, info, bytes) => {
    const k = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
  };
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/made-up-phone-${name}`,
    keys: { p256dh: b64uEncode(pub), auth: b64uEncode(secret) },
    async read(bytes) {
      const body = new Uint8Array(bytes), theirs = body.slice(21, 21 + body[20]);
      const key = await subtle.importKey("raw", theirs, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: key }, kp.privateKey, 256));
      const ikm = await hkdf(secret, shared, new Uint8Array([...enc.encode("WebPush: info\0"), ...pub, ...theirs]), 32);
      const salt = body.slice(0, 16);
      const aes = await subtle.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
      const out = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12) }, aes, body.slice(21 + body[20])));
      return JSON.parse(new TextDecoder().decode(out.slice(0, out.lastIndexOf(2))));
    },
  };
}

// --- Databases, row for row ---------------------------------------------------------------------------------------------
export const tableNames = (db) => db.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
// { "core.items": "<every row as JSON>", ... } of both databases of a copy.
export function snapshot(dbs) {
  const out = {};
  for (const [kind, db] of [["core", dbs.DB], ["mirror", dbs.NEWS]]) for (const t of tableNames(db)) out[`${kind}.${t}`] = JSON.stringify(db.rows(`SELECT * FROM "${t}"`));
  return out;
}
export const changedTables = (was, now) => [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((t) => was[t] !== now[t]).sort();

// --- Calls --------------------------------------------------------------------------------------------------------------
export const ctxOf = () => { const list = []; return { waitUntil: (p) => list.push(Promise.resolve(p).catch((e) => console.error(e))), passThroughOnException() {}, settled: async () => { while (list.length) await list.shift(); } }; };
// Runs fn with the console and the network caught. Push services accept; every other address answers 404.
// web: made-up pages, { address: html }.
export async function caught(fn, web = {}) {
  const names = ["log", "warn", "error"], was = names.map((k) => console[k]), real = globalThis.fetch, lines = [], sent = [];
  names.forEach((k) => { console[k] = (...a) => lines.push(a.map(String).join(" ")); });
  globalThis.fetch = async (u, init) => {
    const url = String(u?.url ?? u);
    sent.push({ url, body: init?.body ?? null });
    if (Object.hasOwn(web, url)) return new Response(web[url], { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    return new Response(null, { status: url.startsWith("https://fcm.googleapis.com/") ? 201 : 404 });
  };
  try { return { out: await fn(), lines, sent }; } finally { names.forEach((k, i) => { console[k] = was[i]; }); globalThis.fetch = real; }
}
// One article that both analysts send, and the feed of the site it stands on.
export const CRANE = "https://daily.example.org/markets/harbour-crane/";
const WEB = { "https://daily.example.org/robots.txt": "User-agent: *", [CRANE]: `<html><head><title>A made-up harbour orders a robot crane</title><link rel="alternate" type="application/rss+xml" href="/feed/"></head><body><p>${"The made-up crane lifts boxes without a driver. ".repeat(12)}</p></body></html>` };
const cranePosts = () => ({ ok: true, items: Array.from({ length: 20 }, (_, i) => ({ title: i < 2 ? `A robot crane, part ${i}` : `Ferry news ${i}`, url: `https://daily.example.org/p${i}`, date: ago((i + 1) * 3 * 60 * MIN), text: "" })), reader: { adapter: "rss", endpoint: "https://daily.example.org/feed/", config: {} } });
// A pool that reads that site and gives each address one key.
export function craneRegistry() {
  const keys = new Map(), keyFor = ({ endpoint }) => { if (!keys.has(endpoint)) keys.set(endpoint, `src_${String(keys.size + 1).padStart(12, "0")}`); return keys.get(endpoint); };
  return registry((s) => ({ key: keyFor(s), result: "added" }), { read: cranePosts });
}
const fullTick = (offset) => Math.floor(Date.now() / (5 * MIN)) * 5 * MIN + offset * MIN;

// A Worker of a build behind a guard that has not looked at anything yet (the loaded module's own remembers its answer).
// guarded: false leaves the guard out.
export async function freshWorker(imp, { guarded = true } = {}) {
  const index = (await imp("index.js")).default;
  if (!guarded) return index;
  return (await imp("copy-guard.js")).makeGuard((await imp("copy-id.generated.js")).BUILD_COPY_ID).guardWorker(index);
}

// One running copy. Everything it answers, logs or sends is kept in heard.
export async function runCopy(built, env, { worker = null, loaded = null } = {}) {
  const { imp, worker: own } = loaded ?? await loadBuilt(built.dir);
  const w = worker ?? own, origin = originOf(built.copy);
  const heard = { answers: [], lines: [], sent: [] };
  const keep = ({ lines, sent }) => { heard.lines.push(...lines); heard.sent.push(...sent); };
  const c = { copy: built.copy, built, imp, worker: w, env, dbs: { DB: env.DB, NEWS: env.NEWS }, heard, origin };
  c.fetch = async (path, { token = null, cookie = null, method = null, body, form, headers = {} } = {}) => {
    const init = { method: method ?? (body !== undefined || form ? "POST" : "GET"), headers: { ...headers } };
    if (token) init.headers.authorization = `Bearer ${token}`;
    if (cookie) init.headers.cookie = cookie;
    if (init.method === "POST") init.headers.origin = origin;
    if (form) { init.headers["content-type"] = "application/x-www-form-urlencoded"; init.body = new URLSearchParams(form).toString(); }
    else if (body !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
    const ctx = ctxOf();
    const got = await caught(async () => { const r = await w.fetch(new Request(`${origin}${path}`, init), env, ctx); const text = await r.text(); await ctx.settled(); return { r, text }; }, WEB);
    keep(got);
    const { r, text } = got.out;
    heard.answers.push({ path, text });
    return { status: r.status, headers: r.headers, text, get json() { return JSON.parse(text); } };
  };
  c.call = async (path, role = "ADMIN", body) => {
    const r = await c.fetch(path, { token: env[`${role}_TOKEN`], ...(body === undefined ? {} : { body }) });
    if (r.status !== 200) throw new Error(`${built.copy} ${path} gave ${r.status}: ${r.text.slice(0, 300)}`);
    return r.json;
  };
  c.tick = async (cron = "* * * * *", at = fullTick(Number(env.TICK_OFFSET_MIN))) => {
    const ctx = ctxOf();
    const got = await caught(async () => { await w.scheduled({ cron, scheduledTime: at }, env, ctx); await ctx.settled(); }, WEB);
    keep(got);
    return got;
  };
  return c;
}

// --- The pair --------------------------------------------------------------------------------------------------------------
const poolRowsOf = (b) => JSON.parse(readFileSync(join(b.folder, "out", "pool-rows.json"), "utf8"));
const followsOf = (b) => JSON.parse(readFileSync(join(b.folder, "out", "subscriptions.json"), "utf8"));
// The pool's key of one of a copy's sources.
export const keyOf = (b, entity, adapter = null) => poolRowsOf(b).find((r) => r.entity === entity && (!adapter || r.adapter === adapter)).key;

// Both builds, each rubric with its own word in it.
export async function buildPair() {
  const built = {};
  for (const copy of COPIES) {
    built[copy] = await builtCopy(copy, { edit: (dir) => appendFileSync(join(dir, "rubric", "analyst-rules.md"), `\n- A made-up rule: ${mark(copy, "rubric")}\n`) });
  }
  return built;
}

// The feed as a copy's binding reaches it. answers: every answer it gave. site: the network of its transcript reader, where every
// page is 404 unless a test brings its own.
function feedBinding(feed, copy, answers, site = async () => new Response(null, { status: 404 })) {
  const through = (fn, opts = {}) => async (args) => { const out = structuredClone(await fn(feed, { copy }, structuredClone(args), opts)); answers.push({ copy, text: JSON.stringify(out) ?? "null", out }); return out; };
  return { pull: through(pull), propose: through(propose), test: through(readOnce), change: through(change),
    transcript: through(transcript, { fetchImpl: site }), slot: through(slot), done: through(done) };
}

// Two running copies on one feed: { a00, a99, feed, built, sources, feedAnswers }. Both follow their own sources and one
// article waits for each: shared.id is in both, the rest is one copy's only.
export async function makePair(built, { dbs = {}, env: over = {}, site } = {}) {
  const asked = craneRegistry();
  const feed = feedEnv({ copies: [], registry: asked });
  const feedAnswers = [], pair = { feed, built, feedAnswers, asked, phones: {} };
  const keys = await vapidKeys();
  const seeded = new Set();
  for (const copy of COPIES) {
    const b = built[copy], tokens = tokensOf(copy);
    feed.DB.db.prepare("INSERT INTO feed_copies VALUES (?, ?, 'active', '2026-01-01T00:00:00.000Z')").run(copy, sha(tokens.FEED_TOKEN));
    for (const { source_key: key, lane, terms } of followsOf(b)) {
      subscribe(feed, copy, key, { lane, terms });
      if (!seeded.has(key)) { seedAt(feed, key, ago(60 * 24 * 60 * MIN)); seeded.add(key); }
    }
    const env = { ...varsOf(b.dir), ...tokens, ...(dbs[copy] ?? copyDbs(copy)), FEED: feedBinding(feed, copy, feedAnswers, site), CONTACT_EMAIL: "ops@example.com",
      PUSH_ENABLED: "1", ...keys, ...over[copy] };
    // A guard of its own, so that one test's answer is never another's.
    const loaded = await loadBuilt(b.dir);
    pair[copy] = await runCopy(b, env, { loaded, worker: await freshWorker(loaded.imp) });
  }
  return pair;
}

export const SHARED_TITLE = "Testco Holdings opens its second plant";
export const OWN = { a00: { entity: "samplex", ticker: "TSX", title: "Samplex Systems ships its first unit" }, a99: { entity: "orchard_robotics", ticker: "TSO", title: "Orchard Robotics signs a first customer" } };
export function addNews(pair) {
  const at = { first_seen: ago(5 * MIN) };
  pair.sharedPoolId = addRow(pair.feed, keyOf(pair.built.a00, "testco", "edgar"), { ...at, title: SHARED_TITLE, url: "https://example.com/shared/second-plant" });
  for (const copy of COPIES) addRow(pair.feed, keyOf(pair.built[copy], OWN[copy].entity), { ...at, title: OWN[copy].title });
  addRow(pair.feed, keyOf(pair.built.a00, "example_kites"), { ...at, title: "Example Kites hires a pilot" });
}

// With the app token, or with { code }. -> the session cookie, or null.
export async function signIn(c, form = { token: c.env.APP_TOKEN }) {
  const r = await c.fetch("/p/login", { form });
  return r.status === 303 ? r.headers.get("set-cookie")?.split(";")[0] ?? null : null;
}
export const codeFor = (copy, n = 1) => `ABCDEFG${copy === "a00" ? "AA" : "BB"}${"234567"[n]}`;
export const issue = (c, label, code) => c.call("/v1/admin/portal-code", "ADMIN", { action: "issue", label, code_sha256: createHash("sha256").update(code).digest("hex") });

// --- What an analyst and a grader do ------------------------------------------------------------------------------------------
// The phone first, then the news, so that an alert has somewhere to go.
export async function settle(c, pair) {
  await c.tick();
  c.cookie = await signIn(c);
  pair.phones[c.copy] = await phone(c.copy);
  const { endpoint, keys } = pair.phones[c.copy];
  const r = await c.fetch("/p/api/push/subscribe", { cookie: c.cookie, body: { endpoint, keys } });
  if (r.status !== 201) throw new Error(`${c.copy} phone: ${r.status} ${r.text}`);
  await c.tick();
}
// Takes the news in and grades every row of both lists, each grade with the copy's own words.
export async function gradeAll(c, score = c.copy === "a00" ? 92 : 71) {
  const run_id = mark(c.copy, "run"), model = "made-up-model";
  const cov = await c.call("/v1/queue/claim", "GRADER", { run_id, model, limit: 50 });
  const g = await c.call("/v1/grades", "GRADER", { claim_id: cov.claim_id, run_id, model, grades: cov.items.map((i) => ({ item_id: i.item_id, ticker: i.ticker, score, read_source: true,
    confidence: 0.8, flags: ["reason:material"], why: `A made-up reason: ${mark(c.copy, "reason")}.`, headline: `Testco opens a second plant, ${mark(c.copy, "headline")}`, tag: "News" })) });
  // A rival's article that names no covered company waits for its page to be read (ROUTE_NAMED): here it was, with nothing in it.
  c.dbs.DB.exec("UPDATE items SET excerpt_status = 'empty' WHERE state = 'skipped' AND skip_reason = 'not_named' AND excerpt_status IS NULL");
  const aux = await c.call("/v1/aux/claim", "GRADER", { run_id, model, limit: 50 });
  const ga = aux.items.length ? await c.call("/v1/aux/grades", "GRADER", { claim_id: aux.claim_id, run_id, model, grades: aux.items.map((i) => ({ item_id: i.item_id, entity: "Example Kites", score: 75,
    band: "digest", read_source: true, confidence: 0.8, flags: ["reason:material"], reads_through: [], why: `A made-up reason: ${mark(c.copy, "auxreason")}.`,
    headline: `Example Kites hires a pilot, ${mark(c.copy, "auxheadline")}`, tag: "News" })) }) : { accepted: 0, rejected: [] };
  return { items: cov.items, aux: aux.items, rejected: [...g.rejected, ...ga.rejected] };
}
export const itemOf = (c, title) => c.dbs.DB.rows("SELECT id, grade_id, ticker FROM items WHERE title = ?", title)[0] ?? null;
export const auxItemOf = (c) => c.dbs.DB.rows("SELECT id, grade_id FROM aux_items WHERE grade_id IS NOT NULL ORDER BY id LIMIT 1")[0] ?? null;
// Labels and notes on the shared article and on an auxiliary one; a label taken back; a source muted; a request; a source
// asked for; a one-time code made and used; a test alert; the pages.
export async function label(c) {
  const shared = itemOf(c, SHARED_TITLE), own = itemOf(c, OWN[c.copy].title), aux = auxItemOf(c);
  await c.call("/v1/feedback", "APP", { item_id: shared.id, label: "too_high", note: `A made-up note: ${mark(c.copy, "label")}` });
  await c.call("/v1/feedback", "APP", { item_id: own.id, label: "high", note: mark(c.copy, "label") });
  await c.call("/v1/feedback/remove", "APP", { item_id: own.id, ticker: own.ticker });
  await c.call("/v1/aux/feedback", "APP", { item_id: aux.id, label: "high", note: mark(c.copy, "auxlabel") });
}
export const MUTED = "example_kites"; // an auxiliary name that both follow
export async function act(c, pair) {
  await label(c);
  await c.call("/v1/source-prefs", "APP", { source_key: keyOf(c.built, MUTED), action: "mute", note: mark(c.copy, "mute") });
  const ask = await c.fetch("/p/api/ask", { cookie: c.cookie, body: { kind: "miss", input: [`A made-up article about ${mark(c.copy, "request")}`, "Its made-up second line.", "Its made-up third line."].join("\n"), why: mark(c.copy, "request") } });
  if (ask.status !== 200) throw new Error(`${c.copy} ask: ${ask.status} ${ask.text}`);
  await c.env.FEED.propose({ token: c.env.FEED_TOKEN, request_id: 1, source: { adapter: "rss", endpoint: `https://${mark(c.copy, "source")}.example.com/feed`, config: {}, name: mark(c.copy, "source"),
    entity: mark(c.copy, "source"), ticker: null, lane: "aux_public", terms: [mark(c.copy, "source")] } });
  await issue(c, "phone", codeFor(c.copy));
  if (!(await signIn(c, { code: codeFor(c.copy) }))) throw new Error(`${c.copy}: its own code did not sign in`);
  await c.fetch("/p/api/push/test", { cookie: c.cookie, body: {} });
  await look(c);
  await c.tick();
}

// The same article sent by each: its places read, one picked with a word of the analyst's own, followed, and a rule kept.
export async function follow(c) {
  const sent = await c.fetch("/p/api/ask", { cookie: c.cookie, body: { kind: "miss", input: CRANE, why: `robot cranes ${mark(c.copy, "request")}`, want_score: 95, keep_finding: "1" } });
  if (sent.status !== 200) throw new Error(`${c.copy} ask: ${sent.status} ${sent.text}`);
  const id = sent.json.request.id, run_id = mark(c.copy, "run");
  await gradeAll(c);
  for (let i = 0; i < 3; i++) await c.tick();
  const { requests } = await c.call("/v1/ask/take", "GRADER", { run_id });
  if (requests.length !== 1 || !requests[0].quoted.places.length) throw new Error(`${c.copy}: nothing to pick: ${JSON.stringify(requests)}`);
  await c.call("/v1/ask/answer", "GRADER", { run_id, request_id: id, picks: [{ place: 1, words: ["robot crane", mark(c.copy, "request")] }], reason: "covers_topic", rule: `robot cranes ${mark(c.copy, "request")}` });
  await c.tick();
  for (const body of [{ request_id: id, do: "keep_rule" }, { request_id: id, do: "narrow", word: ["robot crane", mark(c.copy, "source")] }]) {
    const r = await c.fetch("/p/api/ask/change", { cookie: c.cookie, body });
    if (r.status !== 200) throw new Error(`${c.copy} ${body.do}: ${r.status} ${r.text}`);
  }
  await c.call(`/v1/labels?run_id=${run_id}`, "GRADER");
  const { text } = await c.fetch(`/p/ask?r=${id}`, { cookie: c.cookie });
  return { id, text };
}

// One copy's whole day, from its phone to its pages; the news is there for both.
export async function day(c, pair) {
  await c.tick();
  await c.tick(); // an article that names no covered company waits on Auxiliary for the next tick's read of its page
  const g = await gradeAll(c);
  if (g.rejected.length) throw new Error(`${c.copy}: grades refused: ${JSON.stringify(g.rejected)}`);
  await act(c, pair);
  if (c.env.ASK_EXTEND === "on") await follow(c);
}

// --- Everything one can read ------------------------------------------------------------------------------------------------
// Every GET route of the API with the administrator's token, and every page of a signed-in reader. A route that needs an
// argument is asked about the shared article.
export async function look(c) {
  const { ALLOW } = await c.imp("index.js"), { ROUTES } = await c.imp("portal.js");
  const shared = itemOf(c, SHARED_TITLE), id = shared?.id ?? 1;
  const with_ = { "/v1/company": "?ticker=TST", "/v1/recent": "?ticker=TST", "/v1/item": `?kind=coverage&id=${id}`, "/v1/search": "?q=Testco", "/v1/entity": "?id=testco",
    "/v1/admin/trust": `?grade_id=${shared?.grade_id ?? 1}` };
  const out = [];
  for (const path of [...Object.keys(ALLOW).filter((r) => r.startsWith("GET ")).map((r) => r.slice(4)), "/v1/rubric/aux"]) {
    const r = await c.fetch(`${path}${with_[path] ?? ""}`, { token: c.env.ADMIN_TOKEN });
    out.push({ path, status: r.status, text: r.text });
  }
  for (const { method, path, view } of ROUTES) {
    if (method !== "GET" || !view) continue;
    const at = path.replace(":ticker", "TST") + (view === "item" ? `?kind=coverage&id=${id}` : view === "search" ? "?q=Testco" : "");
    const r = await c.fetch(at, { cookie: c.cookie });
    out.push({ path: at, status: r.status, text: r.text });
  }
  return out;
}

// --- Findings ----------------------------------------------------------------------------------------------------------------
// The rows of the feed's database that belong to a copy.
export const feedRowsOf = (pair, copy) => JSON.stringify(["feed_copies", "subscriptions", "proposals"].map((t) => pair.feed.DB.rows(`SELECT * FROM ${t} WHERE copy_id = ?`, copy)));

// Where a word of the other copy turns up on c's side: tables, answers, log lines, pushes, feed answers, and sources that
// only the other follows. [] when nothing crossed.
export async function crossed(pair, c) {
  const other = otherOf(c.copy), out = [];
  const find = (where, text) => { for (const m of marksIn(other, text)) out.push(`${where}: ${m}`); };
  for (const [t, rows] of Object.entries(snapshot(c.dbs))) find(t, rows);
  for (const a of c.heard.answers) find(a.path, a.text);
  find("log", c.heard.lines.join("\n"));
  find("rubric", JSON.stringify(await c.imp("rubric.generated.js")));
  find("feed rows", feedRowsOf(pair, c.copy));
  const mine = new Set(pair.feed.DB.rows("SELECT source_key FROM subscriptions WHERE copy_id = ?", c.copy).map((r) => r.source_key));
  for (const a of pair.feedAnswers.filter((x) => x.copy === c.copy)) {
    find("feed answer", a.text);
    for (const s of a.out?.sources ?? []) if (!mine.has(s.source_key)) out.push("feed answer: a source it does not follow");
    for (const r of a.out?.rows ?? []) if (!mine.has(r.source_key)) out.push("feed answer: a row it does not follow");
  }
  if (c.dbs.NEWS.rows("SELECT source_key FROM items UNION SELECT source_key FROM mirror_sources").some((r) => !mine.has(r.source_key))) out.push("mirror: a source it does not follow");
  for (const p of await pushesOf(pair, c)) { find("push", JSON.stringify(p.payload)); if (p.to !== c.copy) out.push(`push: sent to ${p.to}`); }
  return [...new Set(out)];
}
// The alerts c sent, read by the phone that got them: [{ to, payload }].
export async function pushesOf(pair, c) {
  const out = [];
  for (const { url, body } of c.heard.sent) {
    const to = COPIES.find((x) => pair.phones[x]?.endpoint === url);
    if (to) out.push({ to, payload: await pair.phones[to].read(body) });
  }
  return out;
}
// Which of its own words c does not hold anywhere: each must be somewhere, or the look above proves nothing.
export async function missing(pair, c) {
  const text = [JSON.stringify(snapshot(c.dbs)), c.heard.answers.map((a) => a.text).join("\n"), feedRowsOf(pair, c.copy)].join("\n");
  return PLACES.map((p) => mark(c.copy, p)).filter((m) => !text.includes(m));
}

// --- Wrong wiring ----------------------------------------------------------------------------------------------------------------
// What goes wrong when a Worker that must refuse is asked and ticked: a request it answers, a tick that does anything, a row
// that changes in any of the databases. [] when it refuses everything.
export async function notRefused(c, reason, watched) {
  const was = watched.map(snapshot), out = [];
  const asked = async (path, opts) => { try { return await c.fetch(path, opts); } catch (e) { return { status: e?.name ?? "Error", text: "", headers: new Headers() }; } };
  for (const [path, token] of [["/health", null], ["/v1/stats", "ADMIN_TOKEN"], ["/v1/feed", "APP_TOKEN"], ["/p/login", null]]) {
    const r = await asked(path, { token: token && c.env[token] });
    if (r.status !== 503 || !r.text.includes(`"reason":"${reason}"`)) out.push(`${path} gave ${r.status}`);
    if (r.headers.get("x-zenith-copy")) out.push(`${path} named a copy`);
  }
  const claim = await asked("/v1/queue/claim", { token: c.env.GRADER_TOKEN, body: { run_id: "wrong", limit: 5 } });
  if (claim.status !== 503) out.push(`a claim gave ${claim.status}`);
  for (const cron of ["* * * * *", "0 11,12 * * *"]) { const { sent } = await c.tick(cron); if (sent.length) out.push(`the cron ${cron} sent something`); }
  watched.forEach((dbs, i) => out.push(...changedTables(was[i], snapshot(dbs)).map((t) => `changed ${t}`)));
  return out;
}
