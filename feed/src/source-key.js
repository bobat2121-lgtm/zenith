// The key of a proposed source, worked out the same way wherever a source is named: src_ and the first 12 hex of
// SHA-256 over the adapter, the endpoint (as a URL, without its fragment) and the config with its keys sorted at
// every level, one per line. Needed before the pool is called: a copy that already follows the source must be
// answered without touching the pool's row.
import { sha256Hex } from "./auth.js";

const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

// The endpoint as the key hashes it, or null when it is not an https address.
export function endpointOf(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return null; }
  if (u.protocol !== "https:") return null;
  u.hash = "";
  return u.href;
}

export async function sourceKeyOf({ adapter, endpoint, config }) {
  return `src_${(await sha256Hex(`${adapter}\n${endpoint}\n${JSON.stringify(sorted(config ?? {}))}`)).slice(0, 12)}`;
}
