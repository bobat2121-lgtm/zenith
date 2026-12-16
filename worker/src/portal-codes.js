// One-time sign-in codes for an analyst's own copy of the portal, and the limit on sign-in tries (migration 0060).
//
// Codes (a copy only: copy is its id, for example "a00"; on every other Worker copy is null and nothing here runs):
//   An administrator makes a code on their own computer (scripts/copy/code.mjs) and sends only its SHA-256 here. The code
//   signs one device in, once, within CODE_HOURS. A guess is looked up by its hash, so a wrong one changes no row and can
//   never use up or cancel somebody's code. A signed-in analyst cannot make one: the route takes the admin token only.
//   Codes are refused while LOGIN_LIMIT is not exactly "on", so a copy whose switch was missed cannot be guessed at freely.
//
// Try limit (LOGIN_LIMIT=on; unset or anything else: no statement, sign-in as before):
//   TRY_MAX wrong tries in TRY_MINUTES per visitor, counting a wrong code and a wrong token alike. A try is reserved
//   before anything is compared, so guesses sent at the same time cannot all slip past; a right answer gives its try back.
//   visitor is an HMAC of the address under APP_TOKEN. No address is stored or logged.
import { json, nowIso, audit } from "./lib.js";
import { hmacSha256, sha256hex, cleanCode, portalMode } from "./portal-auth.js";

export const CODE_HOURS = 24;
export const CODE_LABELS = Object.freeze(["computer", "phone"]);
export const TRY_MAX = 10;
export const TRY_MINUTES = 15;
const TRY_MS = TRY_MINUTES * 60_000;
const HASH_RE = /^[0-9a-f]{64}$/;

export const loginLimitOn = (env) => env?.LOGIN_LIMIT === "on";
// PORTAL_PUBLIC set to redirect or off: /p/login on this Worker's own address no longer opens, so no code could be used.
const portalMoved = (env) => ["redirect", "off"].includes(String(env?.PORTAL_PUBLIC ?? "").trim());

// --- Codes ------------------------------------------------------------------------------
// issueCode -> { id, label, expires_at } | null when a live code with that label exists. One statement, so two calls at
// the same time cannot both win. A hash that was sent before is refused the same way.
export async function issueCode(env, label, codeSha256, now = Date.now()) {
  const expires = nowIso(now + CODE_HOURS * 3_600_000);
  const r = await env.DB.prepare(`INSERT INTO portal_codes (label, code_sha256, created_at, expires_at)
    SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM portal_codes WHERE code_sha256 = ?2
      OR (label = ?1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?3))`)
    .bind(label, codeSha256, nowIso(now), expires).run();
  return r?.meta?.changes === 1 ? { id: r.meta.last_row_id, label, expires_at: expires } : null;
}

// Ends every live code; a device that is already signed in stays signed in. -> how many.
export async function revokeCodes(env, now = Date.now()) {
  const r = await env.DB.prepare("UPDATE portal_codes SET revoked_at = ?1 WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?1")
    .bind(nowIso(now)).run();
  return Number(r?.meta?.changes) || 0;
}

// True for exactly one use of a live code. Throws on a database error (the caller answers 503).
export async function redeemCode(env, code, now = Date.now()) {
  const c = cleanCode(code);
  if (!c) return false;
  const r = await env.DB.prepare(`UPDATE portal_codes SET used_at = ?1
    WHERE code_sha256 = ?2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?1`).bind(nowIso(now), await sha256hex(c)).run();
  return r?.meta?.changes === 1;
}

// --- Tries ------------------------------------------------------------------------------
// The part of an address that stands for one visitor: an IPv4 address whole, an IPv6 address by its /64, because one
// connection usually holds a whole /64. No address: one shared bucket.
export function visitorNetwork(address) {
  const a = String(address || "").trim().toLowerCase().slice(0, 64);
  if (!a.includes(":")) return a;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return mapped[1];
  const [head, tail] = a.split("::");
  const parts = (s) => (s ? s.split(":") : []);
  const groups = tail === undefined ? parts(head)
    : [...parts(head), ...Array(Math.max(0, 8 - parts(head).length - parts(tail).length)).fill("0"), ...parts(tail)];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

// The stored value. The fixed label keeps it apart from the session key, an HMAC under the same secret with a label of its
// own: without one, a crafted address could be stored as that key.
export async function visitorOf(env, request) {
  const mac = await hmacSha256(new TextEncoder().encode(String(env.APP_TOKEN)),
    `zenith-portal-visitor-v1.${visitorNetwork(request.headers.get("cf-connecting-ip"))}`);
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// reserveTry -> { ok: true, visitor, window_start } | { ok: false, retry_after (seconds) }. One batch, so one transaction:
// finished windows go first, then the visitor's count goes up unless it is at TRY_MAX (a refused try writes no row), then
// the row is read back for the window it counted in. Throws on a database error.
export async function reserveTry(env, request, now = Date.now()) {
  const visitor = await visitorOf(env, request);
  const [, up, read] = await env.DB.batch([
    env.DB.prepare("DELETE FROM portal_tries WHERE window_start <= ?").bind(nowIso(now - TRY_MS)),
    env.DB.prepare(`INSERT INTO portal_tries (visitor, window_start, fails) VALUES (?, ?, 1)
      ON CONFLICT (visitor) DO UPDATE SET fails = fails + 1 WHERE fails < ?`).bind(visitor, nowIso(now), TRY_MAX),
    env.DB.prepare("SELECT window_start FROM portal_tries WHERE visitor = ?").bind(visitor),
  ]);
  const window_start = read?.results?.[0]?.window_start;
  if (up?.meta?.changes === 1) return { ok: true, visitor, window_start };
  return { ok: false, retry_after: Math.max(1, Math.ceil((Date.parse(window_start) + TRY_MS - now) / 1000)) };
}

// A right answer is not a wrong try: its reservation goes back, in the window it was taken from. Never throws, because
// the sign-in it belongs to has already succeeded (and has used up its code).
export async function giveBackTry(env, held) {
  try {
    await env.DB.prepare("UPDATE portal_tries SET fails = fails - 1 WHERE visitor = ? AND window_start = ? AND fails > 0")
      .bind(held.visitor, held.window_start).run();
  } catch {
    console.warn("portal sign-in try not given back");
  }
}

// --- POST /v1/admin/portal-code (admin only; index.js checks the token) ------------------------------------------------
// { action: "issue", label: "computer"|"phone", code_sha256 } -> { ok, copy, label, expires_at }
// { action: "revoke_all" } -> { ok, copy, revoked }
// Not a copy: 404 before the body is read, with no statement. issue answers 409 when the code could not be used:
// portal_off (sign-in by session is not set up here), portal_moved (PORTAL_PUBLIC closes this address's sign-in page),
// limit_off (LOGIN_LIMIT is not on), code_live (that label has one).
// Audit rows hold the label and the row id, never the hash.
export async function portalCodeRoute(request, env, who, { copy = null, now = Date.now() } = {}) {
  if (!copy) return json({ error: "not found" }, 404);
  let body;
  try { body = await request.json(); } catch { body = null; }
  try {
    if (body?.action === "revoke_all") {
      const revoked = await revokeCodes(env, now);
      if (revoked > 0) await audit(env.DB, who, { action: "portal_code_revoke", target_kind: "portal_code", target_id: "all", after: { revoked } });
      return json({ ok: true, copy, revoked });
    }
    if (body?.action !== "issue") return json({ error: "action must be issue or revoke_all" }, 400);
    const { label, code_sha256 } = body;
    if (!CODE_LABELS.includes(label)) return json({ error: "label must be computer or phone" }, 400);
    if (typeof code_sha256 !== "string" || !HASH_RE.test(code_sha256)) return json({ error: "code_sha256 must be 64 lower-case hex characters" }, 400);
    if (portalMode(env) !== "session") return json({ error: "portal_off" }, 409);
    if (portalMoved(env)) return json({ error: "portal_moved" }, 409);
    if (!loginLimitOn(env)) return json({ error: "limit_off" }, 409);
    const made = await issueCode(env, label, code_sha256, now);
    if (!made) return json({ error: "code_live" }, 409);
    await audit(env.DB, who, { action: "portal_code_issue", target_kind: "portal_code", target_id: made.id, after: { label, expires_at: made.expires_at } });
    return json({ ok: true, copy, label, expires_at: made.expires_at });
  } catch {
    console.error("portal code route failed");
    return json({ error: "db_error" }, 503);
  }
}
