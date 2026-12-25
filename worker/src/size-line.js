// The size of a covered company from its sheet's front matter, as one line for the lines pass (card-lines.js):
//   Base $50M: FY2026 revenue guidance midpoint ($48-52M), set 2026-11-05 (sheet of 2026-11-18). Market cap $210M (2026-11-13).
// Sheets are written by hand, so every form they use is read: 50_000_000, 12.34e6, ~57000000, a range, a block under
// base:, a holding instead of revenue. A part the sheet lacks is left out; a sheet with neither gives null. Pure.
import { COMPANIES } from "./rubric.generated.js";
import { frontMatter } from "./calendar.js";

const BASIS_MAX = 260;
const SCALES = { K: 1e3, M: 1e6, B: 1e9 };

// "key: value  # comment" at any indent -> { nested, key, value, comment }. A "#" inside quotes is no comment.
function rows(sheet) {
  const out = [];
  for (const line of frontMatter(sheet ?? "").split("\n")) {
    const m = /^(\s*)([a-z][\w]*):\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^#]*?)\s*(?:#\s*(.*))?$/i.exec(line);
    if (m) out.push({ nested: m[1].length > 0, key: m[2], value: m[3].replace(/^["']|["']$/g, "").trim(), comment: (m[4] || "").trim() });
  }
  return out;
}

// "50_000_000", "12.34e6", "~57000000", "100M" -> a number, else null.
function amount(s) {
  const m = /^~?\s*(\d[\d_,]*(?:\.\d+)?(?:e\d{1,2})?)\s*([KMB])?$/i.exec(String(s ?? "").trim());
  if (!m) return null;
  const n = Number(m[1].replace(/[_,]/g, "")) * (SCALES[(m[2] || "").toUpperCase()] || 1);
  return Number.isFinite(n) && n > 0 ? n : null;
}
const short = (n) => String(Number(n.toPrecision(4)));
export const usd = (n) => (n >= 1e9 ? `$${short(n / 1e9)}B` : n >= 1e6 ? `$${short(n / 1e6)}M` : `$${Math.round(n).toLocaleString("en-US")}`);
const count = (n) => Math.round(n).toLocaleString("en-US");
const dayIn = (...texts) => { for (const t of texts) { const m = /\b20\d\d-\d\d-\d\d\b/.exec(t || ""); if (m) return m[0]; } return null; };
const words = (s) => (/[a-z]\s+\S/i.test(s || "") ? s : "");
function clip(s) {
  const t = String(s).replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return t.length <= BASIS_MAX ? t : `${t.slice(0, BASIS_MAX).replace(/\s+\S*$/, "")} ...`;
}

function marketCap(list, asOf) {
  for (const r of list.filter((x) => /^market_cap(?:_usd)?(?:_approx)?$/.test(x.key))) {
    const day = dayIn(r.comment, r.value) ?? asOf;
    const at = day ? ` (${day})` : "";
    const one = amount(r.value);
    if (one) return `Market cap ${usd(one)}${at}.`;
    const range = /^~?(\d[\d_,.]*[KMB]?)\s*-\s*(\d[\d_,.]*[KMB]?)(?=\s|$)/.exec(r.value);
    const lo = range && amount(range[1]), hi = range && amount(range[2]);
    if (lo && hi) return `Market cap ${usd(lo)} to ${usd(hi)}${at}.`;
    // Another currency, as the sheet words it: "C$50M (~US$36M)".
    if (/^~?(?:[A-Z]{1,3}\$|[€£¥])\d/.test(r.value)) return `Market cap ${clip(r.value)}${at}.`;
  }
  return null;
}

function baseLine(list, asOf) {
  const of = (key, nested) => list.find((r) => r.key === key && r.nested === nested);
  const basisRow = list.find((r) => r.key === "base_basis");
  const sheet = asOf ? ` (sheet of ${asOf})` : "";
  const usdRow = of("base_usd", false) ?? of("base", false);
  const unit = of("base_unit", false)?.value;
  const n = amount(usdRow?.value);
  if (n) {
    const basis = words(basisRow?.value) || usdRow.comment;
    if (unit && !/^usd$/i.test(unit)) return `Holds ${count(n)} ${unit}${basis ? `: ${clip(basis)}` : ""}${sheet}.`;
    return `Base ${usd(n)}${basis ? `: ${clip(basis)}` : ""}${sheet}.`;
  }
  // A block under base:, in whole dollars or, where the comment says so, in millions.
  const inner = of("base_usd", true) ?? of("value_usd", true) ?? of("core_default_usd", true);
  const v = amount(inner?.value);
  if (v) {
    const basis = words(basisRow?.value) || of("value_local", true)?.comment.replace(/^[A-Z]{0,2}\$M,\s*/, "") || inner.comment;
    return `Base ${usd(/^US\$M\b/.test(inner.comment) ? v * 1e6 : v)}${basis ? `: ${clip(basis)}` : ""}${sheet}.`;
  }
  const btc = list.find((r) => r.key === "btc_holdings");
  const held = amount(btc?.value);
  const heldDay = dayIn(btc?.comment) ?? asOf;
  return held ? `Holds ${count(held)} BTC${heldDay ? ` (${heldDay})` : ""}; no revenue base.` : null;
}

export function sizeLine(ticker, sheets = COMPANIES) {
  const list = rows(sheets?.[ticker]);
  const asOf = dayIn(list.find((r) => r.key === "as_of")?.value);
  return [baseLine(list, asOf), marketCap(list, asOf)].filter(Boolean).join(" ") || null;
}
