// Copy guard: one code base runs the main Zenith and private copies of it, one copy per analyst, each with its own
// Worker, database and news mirror. The guard runs before every request and every cron tick, so a copy wired to
// another copy's database, mirror or bundle does nothing at all.
//
// Copy mode (the variable COPY_ID or the bundle's BUILD_COPY_ID is set): the variable, the bundle's id, the sealed
// copy_identity row of DB (kind core) and that of NEWS (kind mirror) must all name this copy. If not, or when a
// database cannot be read, every request gets 503 {"error":"copy_mismatch","reason":...}, /health included, and a
// tick writes one log line and stops. Reasons: config (COPY_ID missing or not a copy id), build (the bundle is not
// this copy's), core_db, mirror_db (another copy's row, the wrong kind, no row, no table), db_error.
//
// Owner mode (neither is set): the main Zenith. Its copy_identity table is empty for ever, so one read per isolate
// finds nothing and everything runs as it would without the guard. Only a row found there refuses (core_db: a main
// bundle on a copy's database). A missing table, a database error, a read slower than OWNER_READ_MS, or a guard that
// itself fails never stops the main Zenith. /health reads nothing.
//
// A copy's /health names its Worker (WORKER_NAME, a random name) in the header x-zenith-copy, and never its copy id:
// anyone may ask for that address. The scripts check by it that they reach the right copy, behind its guard.
//
// An ok is remembered for the isolate; a refusal, and an owner read that failed, for RECHECK_MS. A copy's answer also holds
// only for the two database bindings and the id it was given for: Cloudflare may keep an isolate when only the bindings
// change, and the databases it then has are read again. The main Zenith keeps its one read.
import { BUILD_COPY_ID } from "./copy-id.generated.js";
import { copyIdOf } from "./copy-id.js";
import { bindSecGap } from "./excerpt.js";
import { json } from "./lib.js";

export const COPY_ID_RE = /^a[0-9]{2}$/;
export const RECHECK_MS = 30_000;
export const OWNER_READ_MS = 2_000;
export const COPY_READ_MS = 10_000;
export const IDENTITY_SQL = "SELECT copy_id, kind FROM copy_identity LIMIT 1";
export const COPY_HEADER = "x-zenith-copy";

const set = (v) => (v == null ? "" : String(v).trim());

// The identity row, null when there is none. Throws on a database error or after ms.
async function readIdentity(db, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("identity read timed out")), ms); });
  try { return (await Promise.race([db.prepare(IDENTITY_SQL).first(), late])) ?? null; }
  finally { clearTimeout(timer); }
}

// One guard with its own memory. The Worker uses the one below; tests make their own.
export function makeGuard(build = BUILD_COPY_ID, { ownerReadMs = OWNER_READ_MS, copyReadMs = COPY_READ_MS, now = Date.now } = {}) {
  let memory = null; // { answer, until, of }; of: what the copy was wired to when it got the answer
  const remember = (answer, ms, of = null) => { memory = { answer, until: ms === Infinity ? Infinity : now() + ms, of }; return answer; };
  const wiring = (env) => [env.DB, env.NEWS, set(env.COPY_ID)];
  const holds = (env) => { if (!memory || now() >= memory.until) return false; const is = wiring(env); return !memory.of || memory.of.every((x, i) => x === is[i]); };

  // The copy this Worker says it is, or null for the main Zenith. No database read.
  const copyId = (env) => copyIdOf(env, build);

  // What is wrong with one database of copy id, or null.
  async function problem(db, id, kind, reason) {
    let row;
    try { row = await readIdentity(db, copyReadMs); }
    catch (e) { return /no such table/i.test(String(e?.message || e)) ? reason : "db_error"; }
    return row?.copy_id === id && row?.kind === kind ? null : reason;
  }

  async function check(env) {
    const id = copyId(env);
    const no = (reason) => ({ ok: false, copy_id: id, reason });
    if (!id) {
      let row;
      try { row = await readIdentity(env.DB, ownerReadMs); }
      catch { return remember({ ok: true, copy_id: null, reason: null }, RECHECK_MS); }
      return row ? remember(no("core_db"), RECHECK_MS) : remember({ ok: true, copy_id: null, reason: null }, Infinity);
    }
    const of = wiring(env), [coreDb, mirrorDb, named] = of;
    if (!COPY_ID_RE.test(named)) return remember(no("config"), RECHECK_MS, of);
    if (set(build) !== named) return remember(no("build"), RECHECK_MS, of);
    const [core, mirror] = await Promise.all([problem(coreDb, id, "core", "core_db"), problem(mirrorDb, id, "mirror", "mirror_db")]);
    const reason = core || mirror;
    return reason ? remember(no(reason), RECHECK_MS, of) : remember({ ok: true, copy_id: id, reason: null }, Infinity, of);
  }

  // -> { ok, copy_id, reason }. Never throws.
  async function copyGuard(env) {
    try { return holds(env) ? memory.answer : await check(env); }
    catch {
      const id = copyId(env);
      return id ? { ok: false, copy_id: id, reason: "db_error" } : { ok: true, copy_id: null, reason: null };
    }
  }

  // The Worker behind the guard. Handlers other than fetch and scheduled pass through.
  const guardWorker = (worker) => ({
    ...worker,
    async fetch(request, env, ctx) {
      try { bindSecGap(env); } catch { /* the gap it had */ }
      const health = new URL(request.url).pathname === "/health";
      if (!copyId(env) && health) return worker.fetch(request, env, ctx);
      const g = await copyGuard(env);
      if (!g.ok) return json({ error: "copy_mismatch", reason: g.reason }, 503);
      const res = await worker.fetch(request, env, ctx);
      const name = set(env.WORKER_NAME);
      if (!g.copy_id || !health || !name) return res;
      const named = new Response(res.body, res);
      named.headers.set(COPY_HEADER, name);
      return named;
    },
    async scheduled(event, env, ctx) {
      try { bindSecGap(env); } catch { /* the gap it had */ }
      const g = await copyGuard(env);
      if (!g.ok) { console.error("copy guard", JSON.stringify({ refused: g.reason })); return undefined; }
      return worker.scheduled(event, env, ctx);
    },
  });

  return { copyId, copyGuard, guardWorker };
}

export const { copyId, copyGuard, guardWorker } = makeGuard();
