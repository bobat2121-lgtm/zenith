// Phase 4 recommendations: the meta helpers and the RECS switch, shared by the recommender's leaf
// modules (recommend.js, rec-probes.js, rec-sec-seed.js) and by sec-parties.js's dark seed drain.
// Imports ./lib.js only (json for recsOff, dedupeKey for nameInDomain). Also the host and website rules
// the probes, the EX-99.1 "About" link and the owner-typed website share.
//
//   getMeta(db, key)          -> the value text, or null (one primary-key read)
//   setMeta(db, key, value)   -> a prepared upsert statement (run it, or put it in a batch)
//   recsOn(env)               -> true only when RECS is exactly "on"
//   recsOff(env)              -> null when RECS is on, else the fixed 409 every recommendation route
//                                answers before it reads a body or touches D1
import { json, dedupeKey } from "./lib.js";

export async function getMeta(db, key) {
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?1").bind(key).first();
  return row ? row.value : null;
}

export const setMeta = (db, key, value) =>
  db.prepare("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value));

export const recsOn = (env) => env?.RECS === "on";

export const recsOff = (env) => (recsOn(env) ? null : json({ error: "recommendations are off" }, 409));

// --- Hosts and websites (feed probes, EX-99.1 "About" links, owner-typed websites) ----------------------
// Two-label public suffixes that take a third label for the registrable domain.
const TWO_LABEL = new Set(["co.uk", "org.uk", "ac.uk", "com.au", "net.au", "co.jp", "co.nz", "com.br", "co.in", "com.cn", "co.kr", "com.sg", "co.il", "com.mx", "co.za", "com.tw", "com.hk"]);
// The registrable domain of a host: its last two labels, or three under a two-label suffix.
export function registrableDomain(host) {
  const labels = String(host ?? "").toLowerCase().replace(/\.$/, "").split(".").filter(Boolean);
  if (labels.length < 2) return labels.join(".");
  const two = labels.slice(-2).join(".");
  return TWO_LABEL.has(two) && labels.length >= 3 ? labels.slice(-3).join(".") : two;
}
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NOT_PUBLIC_RE = /(?:^|\.)(?:localhost|local|internal|home\.arpa|workers\.dev)$/;
// A host a probe or a website may name: a dotted name, not an IP literal, not a name of a local network, not a
// workers.dev host. One dot at the end names the same host, so it is judged without it.
export function hostAllowed(host) {
  const full = String(host ?? "").toLowerCase(), h = full.replace(/\.$/, "");
  if (!h || !h.includes(".") || h.includes(":") || h.startsWith("[") || IPV4_RE.test(h) || NOT_PUBLIC_RE.test(h)) return false;
  return /^[a-z0-9.-]+$/.test(h) && !h.startsWith(".") && !full.includes("..");
}
// The URL when it is https, has no port and no credentials, and its host passes hostAllowed; else null.
export function safeHttpsUrl(raw, base) {
  let u;
  try { u = base ? new URL(raw, base) : new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.port || u.username || u.password || !hostAllowed(u.hostname)) return null;
  return u;
}
// Whether a host's registrable domain carries a name: its dedupe key without spaces, or one of its
// tokens of 4 or more letters.
export function nameInDomain(host, name) {
  const d = registrableDomain(host).replace(/[^a-z0-9]/g, "");
  const key = dedupeKey(name);
  if (!d || !key) return false;
  if (d.includes(key.replace(/\s+/g, ""))) return true;
  return key.split(" ").some((t) => /^[a-z]{4,}$/.test(t) && d.includes(t));
}
