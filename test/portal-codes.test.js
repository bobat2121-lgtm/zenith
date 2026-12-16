// One-time sign-in codes and the try limit (portal-codes.js, portal.js login, migration 0060).
// Two made-up copies, a00 and a99, each with its own database and APP_TOKEN. The copy id is handed to the portal and to
// the admin route as an argument, as index.js does. Documentation addresses only (192.0.2.x, 198.51.100.x, 2001:db8::).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { hookJsonImports } from "./helpers/worker-env.js";
import { D1 } from "./helpers/d1.js";
import { APP, ORIGIN, TOKENS, pfetch, sessionCookie, sessionEnv, spyDb, stripNonce } from "./helpers/portal.js";

hookJsonImports();
const { default: worker, ALLOW } = await import("../worker/src/index.js");
const { portal } = await import("../worker/src/portal.js");
const { portalCodeRoute, issueCode, redeemCode, reserveTry, giveBackTry, visitorNetwork, visitorOf, TRY_MAX } = await import("../worker/src/portal-codes.js");
const { createPairing, SESSION_COOKIE } = await import("../worker/src/portal-auth.js");
const { whoFor } = await import("../worker/src/lib.js");
const { newCode, hashCode } = await import("../scripts/copy/code.mjs");

const T0 = Date.parse("2030-01-09T15:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const HOME = "192.0.2.10";
const STRANGER = "198.51.100.7";

// D1 runs a batch as one transaction that nothing else can enter. The shared stand-in yields between a batch's
// statements, which a test with requests in parallel would notice; this one does not.
class AtomicD1 extends D1 {
  async batch(stmts) {
    this.db.exec("BEGIN");
    try {
      const out = stmts.map((s) => {
        if (s._isRead()) return { success: true, results: s._prep().all(...s.args).map((r) => ({ ...r })), meta: {} };
        const r = s._prep().run(...s.args);
        return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      });
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
const APP_A99 = "portal-test-app-token-of-the-other-copy-99";
const copyEnv = (extra = {}) => ({ DB: new AtomicD1(), ...TOKENS, LOGIN_LIMIT: "on", ...extra });
const count = (env, table) => env.DB.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const rows = (env, table) => env.DB.db.prepare(`SELECT * FROM ${table}`).all().map((r) => ({ ...r }));

// One portal request in a copy (copy null: any other Worker), at a set time, from a set address.
async function hit(env, path, { copy = "a00", now = T0, ip = HOME, ...opts } = {}) {
  const shim = { fetch: (request) => portal(request, env, new URL(request.url), { copy, now: () => now }) };
  return pfetch(shim, env, path, { ...opts, headers: { ...(ip ? { "cf-connecting-ip": ip } : {}), ...opts.headers } });
}
const signIn = (env, form, opts = {}) => hit(env, "/p/login", { method: "POST", origin: ORIGIN, form, ...opts });
const cookieOf = (r) => (r.headers.get("set-cookie") || "").split(";")[0];
const isIn = (r) => r.status === 303 && r.headers.get("location") === "/p/coverage" && cookieOf(r).startsWith(`${SESSION_COOKIE}=v1.`);

async function admin(env, body, { copy = "a00", now = T0 } = {}) {
  const request = new Request(`${ORIGIN}/v1/admin/portal-code`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
  const r = await portalCodeRoute(request, env, whoFor("admin", request), { copy, now });
  return { status: r.status, body: await r.json() };
}
async function makeCode(env, label = "computer", opts = {}) {
  const code = newCode();
  const r = await admin(env, { action: "issue", label, code_sha256: hashCode(code) }, opts);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return code;
}

// --- Migration 0060 -----------------------------------------------------------------------
test("0060 adds two tables and one index, and changes nothing else", () => {
  const sql = readFileSync(new URL("../worker/migrations/0060_portal_codes.sql", import.meta.url), "utf8").replace(/--[^\n]*/g, "");
  const stmts = sql.split(";").map((s) => s.trim()).filter(Boolean);
  assert.deepEqual(stmts.map((s) => /^CREATE (TABLE|INDEX) (\w+)/.exec(s)?.slice(1)), [["TABLE", "portal_codes"], ["TABLE", "portal_tries"], ["INDEX", "idx_portal_tries_window"]]);
  const db = new D1();
  assert.throws(() => db.exec("INSERT INTO portal_codes (label, code_sha256, created_at, expires_at) VALUES ('tablet','x','t','t')"), /CHECK/);
  const plan = db.db.prepare("EXPLAIN QUERY PLAN DELETE FROM portal_tries WHERE window_start <= 'x'").all().map((r) => r.detail).join();
  assert.match(plan, /idx_portal_tries_window/);
});

// --- Codes --------------------------------------------------------------------------------
test("a code made by the command signs in through the Worker, typed in lower case with a space", async () => {
  const env = copyEnv();
  const code = await makeCode(env);
  assert.match(code, /^[A-Z2-7]{10}$/);
  const r = await signIn(env, { code: ` ${code.slice(0, 5).toLowerCase()} ${code.slice(5).toLowerCase()} ` });
  assert.ok(isIn(r), `status ${r.status}`);
  // The cookie is today's: it opens the portal. Only the hash was stored.
  assert.equal((await hit(env, "/p", { cookie: cookieOf(r) })).status, 302);
  const [row] = rows(env, "portal_codes");
  assert.equal(row.code_sha256, createHash("sha256").update(code).digest("hex"));
  assert.ok(!JSON.stringify([rows(env, "portal_codes"), rows(env, "audit_log")]).includes(code));
});

test("two copies: the computer and the phone code each sign in once; one copy's codes and cookie are refused by the other", async () => {
  const a00 = copyEnv();
  const a99 = copyEnv({ APP_TOKEN: APP_A99 });
  for (const [env, other, copy, otherCopy] of [[a00, a99, "a00", "a99"], [a99, a00, "a99", "a00"]]) {
    for (const label of ["computer", "phone"]) {
      const code = await makeCode(env, label, { copy });
      assert.equal((await signIn(other, { code }, { copy: otherCopy })).status, 403, `${copy}'s ${label} code at ${otherCopy}`);
      const r = await signIn(env, { code }, { copy });
      assert.ok(isIn(r), `${copy} ${label}`);
      const again = await signIn(env, { code }, { copy });
      assert.equal(again.status, 403, "a second use");
      assert.equal(again.headers.get("set-cookie"), null);
      const there = await hit(other, "/p/coverage", { copy: otherCopy, cookie: cookieOf(r) });
      assert.deepEqual([there.status, there.headers.get("location")], [303, "/p/login"], "the cookie opens its own copy only");
    }
  }
});

test("30 uses of one code at the same time give one session", async () => {
  const env = copyEnv();
  const code = await makeCode(env);
  const all = await Promise.all(Array.from({ length: 30 }, (_, i) => signIn(env, { code }, { ip: `192.0.2.${i + 1}` })));
  assert.equal(all.filter(isIn).length, 1);
  assert.equal(all.filter((r) => r.headers.get("set-cookie")).length, 1);
});

test("a code works until 24 hours, not at 24 hours", async () => {
  const env = copyEnv();
  const a = await makeCode(env, "computer");
  const b = await makeCode(env, "phone");
  assert.equal((await signIn(env, { code: a }, { now: T0 + 24 * HOUR })).status, 403);
  assert.ok(isIn(await signIn(env, { code: b }, { now: T0 + 24 * HOUR - 1 })));
});

test("the admin route: issue, code_live, revoke_all, bad bodies; audit rows hold no hash", async () => {
  const env = copyEnv();
  const code = newCode();
  const hash = hashCode(code);
  const made = await admin(env, { action: "issue", label: "phone", code_sha256: hash });
  assert.deepEqual(made, { status: 200, body: { ok: true, copy: "a00", label: "phone", expires_at: iso(T0 + 24 * HOUR) } });
  // One live code for each label; the other label is free.
  assert.deepEqual(await admin(env, { action: "issue", label: "phone", code_sha256: hashCode(newCode()) }), { status: 409, body: { error: "code_live" } });
  assert.deepEqual(await admin(env, { action: "issue", label: "computer", code_sha256: hash }), { status: 409, body: { error: "code_live" } }, "the same hash twice");
  await makeCode(env, "computer");
  // revoke_all ends both unused codes.
  assert.deepEqual(await admin(env, { action: "revoke_all" }), { status: 200, body: { ok: true, copy: "a00", revoked: 2 } });
  assert.equal((await signIn(env, { code })).status, 403);
  assert.equal((await admin(env, { action: "revoke_all" })).body.revoked, 0);
  // A label is free again once its code is used or has expired.
  const used = await makeCode(env, "phone");
  const session = cookieOf(await signIn(env, { code: used }));
  await makeCode(env, "phone");
  await makeCode(env, "phone", { now: T0 + 24 * HOUR });
  // Ending the codes ends no session.
  assert.equal((await admin(env, { action: "revoke_all" }, { now: T0 + 24 * HOUR })).body.revoked, 1);
  assert.equal((await hit(env, "/p", { cookie: session })).status, 302);
  const before = count(env, "portal_codes");
  for (const body of ["", "[]", "null", {}, { action: "list" }, { action: "issue" }, { action: "issue", label: "tablet", code_sha256: hash },
    { action: "issue", label: "phone", code_sha256: hash.toUpperCase() }, { action: "issue", label: "phone", code_sha256: code }, { action: "issue", label: "phone", code_sha256: [hash] }]) {
    assert.equal((await admin(env, body)).status, 400, JSON.stringify(body));
  }
  assert.equal(count(env, "portal_codes"), before);
  const audit = rows(env, "audit_log");
  assert.deepEqual([...new Set(audit.map((r) => r.action))].sort(), ["portal_code_issue", "portal_code_revoke"]);
  assert.equal(audit.filter((r) => r.action === "portal_code_revoke").length, 2, "a revoke that ended nothing writes no row");
  assert.deepEqual([audit[0].target_kind, audit[0].target_id, JSON.parse(audit[0].after_json)], ["portal_code", "1", { label: "phone", expires_at: iso(T0 + 24 * HOUR) }]);
  for (const r of rows(env, "portal_codes")) assert.ok(!JSON.stringify(audit).includes(r.code_sha256));
});

test("ten issues of one label at the same time: one wins", async () => {
  const env = copyEnv();
  const all = await Promise.all(Array.from({ length: 10 }, () => issueCode(env, "phone", hashCode(newCode()), T0)));
  assert.equal(all.filter(Boolean).length, 1);
  assert.equal(count(env, "portal_codes"), 1);
});

test("issue is refused while the copy could not accept the code; revoke_all always works", async () => {
  const body = { action: "issue", label: "phone", code_sha256: hashCode(newCode()) };
  for (const [extra, error] of [[{ LOGIN_LIMIT: undefined }, "limit_off"], [{ LOGIN_LIMIT: "ON" }, "limit_off"], [{ LOGIN_LIMIT: "off" }, "limit_off"],
    [{ PORTAL_MODE: "off" }, "portal_off"], [{ APP_TOKEN: APP.slice(0, 31) }, "portal_off"], [{ APP_TOKEN: undefined }, "portal_off"],
    [{ PORTAL_PUBLIC: "redirect" }, "portal_moved"], [{ PORTAL_PUBLIC: " off " }, "portal_moved"]]) {
    const env = copyEnv(extra);
    assert.deepEqual(await admin(env, body), { status: 409, body: { error } }, JSON.stringify(extra));
    assert.equal(count(env, "portal_codes"), 0);
    assert.equal((await admin(env, { action: "revoke_all" })).status, 200);
  }
});

test("a copy whose LOGIN_LIMIT is not exactly on refuses a live code without a statement, and still takes its app token", async () => {
  const env = copyEnv();
  const code = await makeCode(env);
  for (const v of [undefined, "off", "ON", "1"]) {
    const spy = spyDb(env.DB);
    const e = { ...env, DB: spy, LOGIN_LIMIT: v };
    assert.equal((await signIn(e, { code })).status, 403, String(v));
    assert.deepEqual(spy.seen, []);
    assert.ok(isIn(await signIn(e, { token: APP })));
  }
  assert.ok(isIn(await signIn(env, { code })), "the code was not used up");
});

// --- A signed-in analyst cannot make a code -------------------------------------------------
test("in a copy /p/pair is 404 for every method, signed in or not, and writes nothing", async () => {
  const env = copyEnv();
  const cookie = cookieOf(await signIn(env, { code: await makeCode(env) }));
  for (const method of ["GET", "HEAD", "POST"]) {
    for (const opts of [{ cookie }, {}]) {
      for (const path of ["/p/pair", "/p/pair/", "/p//pair"]) {
        assert.equal((await hit(env, path, { method, origin: ORIGIN, form: method === "POST" ? {} : undefined, ...opts })).status, 404, `${method} ${path}`);
      }
    }
  }
  assert.equal(count(env, "portal_pairings"), 0);
  assert.equal(count(env, "portal_codes"), 1);
});

test("the footer has no pairing link in a copy, and has it everywhere else", async () => {
  const env = copyEnv();
  const cookie = await sessionCookie(env, T0);
  const inCopy = await hit(env, "/p/search", { cookie });
  assert.equal(inCopy.status, 200);
  assert.match(inCopy.text, /Sign out<\/button><\/form><\/footer>/);
  assert.ok(!inCopy.text.includes("/p/pair"));
  const outside = await hit(env, "/p/search", { cookie, copy: null });
  assert.ok(outside.text.includes(`<footer>Signed in on this device · <form method="post" action="/p/logout"><button type="submit">Sign out</button></form> · <a href="/p/pair">Pair a device</a></footer>`));
});

test("the admin route takes no cookie and no app token", async () => {
  const env = copyEnv();
  const cookie = await sessionCookie(env);
  const json = { action: "issue", label: "phone", code_sha256: hashCode(newCode()) };
  assert.deepEqual(ALLOW["POST /v1/admin/portal-code"], ["admin"]);
  assert.equal((await pfetch(worker, env, "/v1/admin/portal-code", { method: "POST", cookie, origin: ORIGIN, json })).status, 401);
  for (const token of [TOKENS.APP_TOKEN, TOKENS.GRADER_TOKEN]) {
    assert.equal((await pfetch(worker, env, "/v1/admin/portal-code", { method: "POST", cookie, json, headers: { authorization: `Bearer ${token}` } })).status, 403);
  }
  assert.equal(count(env, "portal_codes"), 0);
});

test("in a copy a pairing code is never read: a live one does not sign in", async () => {
  const env = copyEnv();
  const { code } = await createPairing(env, T0);
  const spy = spyDb(env.DB);
  assert.equal((await signIn({ ...env, DB: spy }, { code })).status, 403);
  assert.ok(spy.seen.length > 0 && spy.seen.every((s) => !s.includes("portal_pairings")));
  assert.equal(rows(env, "portal_pairings")[0].fails, 0);
});

// --- The try limit --------------------------------------------------------------------------
test("10 wrong tries, then 429 even with the right code; another visitor still signs in with it; a new window opens after 15 minutes", async () => {
  const env = copyEnv();
  const code = await makeCode(env, "computer");
  const phone = await makeCode(env, "phone");
  // Codes and tokens share the count.
  for (let i = 0; i < TRY_MAX; i++) {
    const r = await signIn(env, i % 2 ? { code: newCode() } : { token: `wrong-${i}` }, { ip: STRANGER, now: T0 + i * 1000 });
    assert.equal(r.status, 403, `try ${i + 1}`);
  }
  const writes = () => env.DB.db.prepare("SELECT total_changes() AS n").get().n;
  const before = writes();
  for (const form of [{ code }, { token: APP }, { code: newCode() }]) {
    const r = await signIn(env, form, { ip: STRANGER, now: T0 + 5 * MIN });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get("retry-after"), "600");
    assert.equal(r.headers.get("set-cookie"), null);
    assert.match(r.text, /Too many tries\. Wait 10 minutes, then try again\./);
  }
  assert.equal(writes(), before, "a refused try writes nothing");
  // The stranger cancelled nothing.
  assert.ok(isIn(await signIn(env, { code }, { now: T0 + 5 * MIN })));
  assert.equal((await signIn(env, { code: phone }, { ip: STRANGER, now: T0 + 15 * MIN - 1 })).status, 429);
  assert.ok(isIn(await signIn(env, { code: phone }, { ip: STRANGER, now: T0 + 15 * MIN })));
});

test("30 wrong tries at the same time: at most 10 are compared", async () => {
  const env = copyEnv();
  let compared = 0;
  const spy = { prepare: (sql) => { if (/UPDATE portal_codes SET used_at/.test(sql)) compared++; return env.DB.prepare(sql); }, batch: (s) => env.DB.batch(s) };
  const all = await Promise.all(Array.from({ length: 30 }, () => signIn({ ...env, DB: spy }, { code: newCode() })));
  assert.equal(compared, TRY_MAX);
  assert.equal(all.filter((r) => r.status === 403).length, TRY_MAX);
  assert.equal(all.filter((r) => r.status === 429).length, 30 - TRY_MAX);
  assert.deepEqual(rows(env, "portal_tries").map((r) => r.fails), [TRY_MAX]);
});

test("a right answer gives its try back; an empty, cross-origin or wrong-type post is not a try", async () => {
  const env = copyEnv();
  for (let i = 0; i < TRY_MAX + 5; i++) assert.ok(isIn(await signIn(env, { token: APP })));
  assert.deepEqual(rows(env, "portal_tries").map((r) => r.fails), [0]);
  for (let i = 0; i < TRY_MAX + 5; i++) {
    assert.equal((await signIn(env, {})).status, 403);
    assert.equal((await signIn(env, { code: "   " })).status, 403);
    assert.equal((await signIn(env, { code: newCode() }, { origin: "https://other.example.com" })).status, 403);
    assert.equal((await hit(env, "/p/login", { method: "POST", origin: ORIGIN, json: { code: newCode() } })).status, 415);
  }
  assert.deepEqual(rows(env, "portal_tries").map((r) => r.fails), [0]);
});

test("a try given back late does not lower a newer window's count", async () => {
  const env = copyEnv();
  const request = new Request(ORIGIN, { headers: { "cf-connecting-ip": HOME } });
  const held = await reserveTry(env, request, T0);
  await reserveTry(env, request, T0 + 15 * MIN);
  await giveBackTry(env, held);
  assert.deepEqual(rows(env, "portal_tries").map((r) => [r.window_start, r.fails]), [[iso(T0 + 15 * MIN), 1]]);
});

test("finished windows are removed by the next try", async () => {
  const env = copyEnv();
  for (let i = 1; i <= 5; i++) await signIn(env, { code: newCode() }, { ip: `198.51.100.${i}` });
  assert.equal(count(env, "portal_tries"), 5);
  await signIn(env, { code: newCode() }, { now: T0 + 15 * MIN });
  assert.equal(count(env, "portal_tries"), 1);
});

test("a visitor: an IPv4 address, an IPv6 /64, or one shared bucket; never stored as an address", async () => {
  assert.equal(visitorNetwork(HOME), HOME);
  assert.equal(visitorNetwork(`::ffff:${HOME}`), HOME);
  const net = visitorNetwork("2001:db8:1:2:3:4:5:6");
  for (const a of ["2001:db8:1:2::1", "2001:0DB8:0001:0002:ffff::", "2001:db8:1:2::"]) assert.equal(visitorNetwork(a), net, a);
  for (const a of ["2001:db8:1:3::1", "2001:db8:1::2", "2001:db8::1:2"]) assert.notEqual(visitorNetwork(a), net, a);
  assert.equal(visitorNetwork("2001:db8::1"), visitorNetwork("2001:db8:0:0:1:2:3:4"));
  assert.equal(visitorNetwork(null), "");
  const env = copyEnv();
  for (let i = 0; i < TRY_MAX; i++) await signIn(env, { code: newCode() }, { ip: `2001:db8:1:2::${i + 1}` });
  assert.equal((await signIn(env, { code: newCode() }, { ip: "2001:db8:1:2:aaaa::1" })).status, 429, "the same /64");
  assert.equal((await signIn(env, { code: newCode() }, { ip: "2001:db8:1:3::1" })).status, 403, "another /64");
  for (let i = 0; i < TRY_MAX; i++) await signIn(env, { code: newCode() }, { ip: null });
  assert.equal((await signIn(env, { code: newCode() }, { ip: null })).status, 429, "no address: one bucket");
  const stored = rows(env, "portal_tries");
  assert.equal(stored.length, 3);
  assert.ok(stored.every((r) => /^[0-9a-f]{64}$/.test(r.visitor)), "an HMAC, not an address");
});

test("the stored visitor value is never the session key, whatever the address says", async () => {
  const env = copyEnv();
  const visitor = (address) => visitorOf(env, new Request(ORIGIN, { headers: { "cf-connecting-ip": address } }));
  for (const epoch of ["0", "7", ""]) {
    const key = createHmac("sha256", APP).update(`zenith-portal-session-v1.${epoch}`).digest("hex");
    for (const address of [`zenith-portal-session-v1.${epoch}`, epoch, "", HOME]) assert.notEqual(await visitor(address), key);
  }
  assert.equal(await visitor(HOME), createHmac("sha256", APP).update(`zenith-portal-visitor-v1.${HOME}`).digest("hex"));
});

test("a database error: a copy answers 503 with no cookie; any other Worker signs in and logs one line", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  const broken = { prepare() { throw new Error("D1_ERROR"); }, batch() { throw new Error("D1_ERROR"); } };
  const env = copyEnv({ DB: broken });
  for (const form of [{ token: APP }, { code: newCode() }]) {
    const r = await signIn(env, form);
    assert.deepEqual([r.status, r.headers.get("set-cookie")], [503, null]);
  }
  assert.deepEqual(await admin(env, { action: "issue", label: "phone", code_sha256: hashCode("x") }), { status: 503, body: { error: "db_error" } });
  warn.mock.resetCalls();
  assert.ok(isIn(await signIn(env, { token: APP }, { copy: null })));
  assert.equal(warn.mock.callCount(), 1);
  // The limit works but the code table does not: refused as well. A failed give-back does not undo a sign-in.
  const db = new AtomicD1();
  const half = { batch: (s) => db.batch(s), prepare: (sql) => { if (/^UPDATE portal_/.test(sql)) throw new Error("D1_ERROR"); return db.prepare(sql); } };
  assert.equal((await signIn(copyEnv({ DB: half }), { code: newCode() })).status, 503);
  assert.ok(isIn(await signIn(copyEnv({ DB: half }), { token: APP })));
});

test("the copy's sign-in page takes a code only", async () => {
  const env = copyEnv();
  const r = await hit(env, "/p/login");
  assert.equal(r.status, 200);
  assert.match(r.text, /Enter the one-time code you were given/);
  assert.doesNotMatch(r.text, /name="token"|App token|pairing code/i);
  for (const bad of [await signIn(env, { code: newCode() }), await signIn(env, { token: "wrong" })]) {
    assert.equal(bad.status, 403);
    assert.match(bad.text, /Not signed in\./);
    assert.doesNotMatch(bad.text, /App token|pairing code/i);
  }
});

// --- Ending old sessions --------------------------------------------------------------------
test("moving the portal away closes the old door, and a new session epoch ends the old cookies", async () => {
  const env = copyEnv();
  const now = Date.now();
  const cookie = cookieOf(await signIn(env, { code: await makeCode(env, "computer", { now }) }, { now }));
  assert.equal((await pfetch(worker, env, "/p", { cookie })).status, 302, "the cookie works today");
  const moved = { ...env, PORTAL_PUBLIC: "redirect", ZENITH_PUBLIC_URL: "https://gate.example.com" };
  const get = await pfetch(worker, moved, "/p/coverage", { cookie });
  assert.deepEqual([get.status, get.headers.get("location")], [308, "https://gate.example.com/p/coverage"]);
  assert.equal((await pfetch(worker, moved, "/p/api/feedback", { method: "POST", cookie, origin: ORIGIN, json: {} })).status, 403);
  // A code is made exactly while this address's sign-in page opens, whatever the switch holds.
  for (const v of [undefined, "", "on", "OFF", "yes", "redirect", " redirect ", "off", "off\n"]) {
    const e = copyEnv({ PORTAL_PUBLIC: v, ZENITH_PUBLIC_URL: "https://gate.example.com" });
    const opens = (await pfetch(worker, e, "/p/login")).status === 200;
    const made = (await admin(e, { action: "issue", label: "phone", code_sha256: hashCode(newCode()) })).status === 200;
    assert.equal(made, opens, JSON.stringify(v));
  }
  // Back on with a new epoch: the same cookie is sent to sign-in.
  const back = { ...env, PORTAL_PUBLIC: "on", PORTAL_SESSION_EPOCH: "2" };
  const again = await pfetch(worker, back, "/p/coverage", { cookie });
  assert.deepEqual([again.status, again.headers.get("location")], [303, "/p/login"]);
});

// --- Not a copy: nothing changes --------------------------------------------------------------
test("not a copy: the admin route is 404 before the body is read, with no statement", async () => {
  const spy = spyDb(new D1());
  const env = { ...TOKENS, DB: spy, LOGIN_LIMIT: "on" };
  const r = await pfetch(worker, env, "/v1/admin/portal-code", { method: "POST", json: { action: "revoke_all" }, headers: { authorization: `Bearer ${TOKENS.ADMIN_TOKEN}` } });
  assert.deepEqual([r.status, JSON.parse(r.text)], [404, { error: "not found" }]);
  const unread = { json() { throw new Error("the body was read"); } };
  assert.equal((await portalCodeRoute(unread, env, null, {})).status, 404);
  assert.deepEqual(spy.seen, []);
});

test("not a copy, LOGIN_LIMIT unset: the sign-in page, its answers and its statements are as before", async () => {
  const env = sessionEnv();
  const form = `<form class="signin" method="post" action="/p/login"><label>App token <input type="password" name="token" autocomplete="current-password" required></label><button type="submit">Sign in</button></form>
<h2>Or a pairing code</h2>
<form class="signin" method="post" action="/p/login"><label>Pairing code <input type="text" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="20" required></label><button type="submit">Sign in</button></form>
<p class="empty">Make a pairing code on a device that is already signed in (Pair a device).</p>`;
  const page = await pfetch(worker, env, "/p/login");
  assert.ok(page.text.includes(form));
  const { code } = await createPairing(env);
  const spy = spyDb(env.DB);
  const e = { ...env, DB: spy };
  const post = (f) => pfetch(worker, e, "/p/login", { method: "POST", origin: ORIGIN, form: f });
  const wrong = await post({ token: "wrong" });
  assert.equal(wrong.status, 403);
  assert.equal(stripNonce(wrong.text, wrong.headers).replace(`<p role="alert">Not signed in.</p>`, ""), stripNonce(page.text, page.headers));
  for (let i = 0; i < 20; i++) assert.equal((await post({ token: `wrong-${i}` })).status, 403, "no limit");
  assert.ok(isIn(await post({ token: APP })));
  assert.deepEqual(spy.seen, [], "a token sign-in makes no statement");
  assert.ok(isIn(await post({ code })));
  assert.equal(spy.seen.length, 3);
  assert.ok(spy.seen.every((s) => /portal_pairings/.test(s)), "a pairing code makes its three statements only");
});

test("not a copy, LOGIN_LIMIT on: the limit counts tokens and pairing codes, and never touches portal_codes", async () => {
  const env = { ...TOKENS, DB: new AtomicD1(), LOGIN_LIMIT: "on" };
  const { code } = await createPairing(env, T0);
  const spy = spyDb(env.DB);
  const e = { ...env, DB: spy };
  assert.ok(isIn(await signIn(e, { code }, { copy: null })));
  for (let i = 0; i < TRY_MAX; i++) assert.equal((await signIn(e, i % 2 ? { code: newCode() } : { token: "wrong" }, { copy: null })).status, 403);
  const r = await signIn(e, { token: APP }, { copy: null });
  assert.equal(r.status, 429);
  assert.match(r.text, /App token/, "the page keeps its own form");
  assert.ok(spy.seen.every((s) => !/portal_codes/.test(s)));
});

test("index.js takes the copy id from the Worker's own identity (copy-guard.js): pairing is closed and codes can be made", async () => {
  const env = copyEnv({ COPY_ID: "a00" });
  assert.equal((await pfetch(worker, env, "/p/pair")).status, 404);
  const r = await pfetch(worker, env, "/v1/admin/portal-code", { method: "POST", json: { action: "revoke_all" }, headers: { authorization: `Bearer ${TOKENS.ADMIN_TOKEN}` } });
  assert.deepEqual([r.status, JSON.parse(r.text).copy], [200, "a00"]);
});

test("an empty code is refused with no statement", async () => {
  const spy = spyDb(new D1());
  assert.equal(await redeemCode({ DB: spy }, "  ", T0), false);
  assert.deepEqual(spy.seen, []);
});
