// The key of a source, worked out from what it fetches, so separate builds (and the collector that polls it) agree
// on the key without asking each other.
//   edgar           "edgar_" + the CIK without leading zeros
//   anything else   "src_" + the first 12 hex digits of SHA-256 of adapter, endpoint and config, one a line; the
//                   config is JSON with its keys sorted at every level
import { createHash } from "node:crypto";

const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

// The SEC identifier as 10 digits. Throws on anything else.
function cikOf(value) {
  const digits = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,10}$/.test(digits) || /^0+$/.test(digits)) throw new Error("edgar: config.cik must be 1 to 10 digits, not all zero");
  return digits.padStart(10, "0");
}

// The address without its fragment; "" for an SEC source. Throws on a bad one, and on one that is not https.
export function canonicalEndpoint({ adapter, endpoint }) {
  if (adapter === "edgar") return "";
  let url;
  try { url = new URL(String(endpoint ?? "")); } catch { throw new Error("the endpoint is not an address"); }
  if (url.protocol !== "https:") throw new Error("the endpoint must be an https address");
  url.hash = "";
  return url.href;
}

// The config with its keys sorted. For an SEC source exactly { cik }: the collector adds the filing types.
export function canonicalConfig({ adapter, config }) {
  return adapter === "edgar" ? { cik: cikOf(config?.cik) } : sorted(config ?? {});
}

export function sourceKey(row) {
  if (row.adapter === "edgar") return `edgar_${Number(cikOf(row.config?.cik))}`;
  const text = [row.adapter, canonicalEndpoint(row), JSON.stringify(canonicalConfig(row))].join("\n");
  return `src_${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
}
