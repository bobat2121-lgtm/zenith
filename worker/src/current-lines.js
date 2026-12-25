// The line a card shows under its headline (card-lines.js writes them): one read by primary key for a set of cards.
// CARD_LINES must be on: off or write runs no statement and changes no row, so every page and answer stays as it was.
// This module imports view-switches.js only, so the portal and the brief may use it (portal-brief.js, brief.js and
// mobile.js get addLines handed in, their import closure being pinned).
import { cardLinesMode, cardWatchOn } from "./view-switches.js";

// A line stands for the headline its item has now; one written under another headline, a refused one or none leaves the
// card its grade's why.
export const CURRENT_SQL = `SELECT l.kind, l.item_id, l.ticker, l.headline, l.line, l.watch FROM json_each(?1) j
  CROSS JOIN card_lines l ON l.kind = json_extract(j.value, '$[0]') AND l.item_id = json_extract(j.value, '$[1]') AND l.ticker = json_extract(j.value, '$[2]')
 WHERE l.state = 'line' AND l.headline = CASE l.kind WHEN 'aux' THEN (SELECT a.headline FROM aux_items a WHERE a.id = l.item_id) ELSE (SELECT i.headline FROM items i WHERE i.id = l.item_id) END`;

const keyOf = (kind, id, ticker) => `${kind}|${id}|${ticker}`;

// rows: cards of any page or answer ({ item_id | id, grade_ticker | ticker }); kind: "coverage" or "aux", or a function of
// the row. Each row with a current line gets card_line, and card_watch with CARD_WATCH=on; its why stays. The line goes on
// where the headline stops, so a row that does not carry its headline gets it as card_headline, and the pages that draw
// the original title draw the headline above a line. Never throws: on any error no row changes. -> rows
export async function addLines(env, rows, kind) {
  const cards = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === "object");
  if (cardLinesMode(env) !== "on" || !cards.length) return rows;
  try {
    const keyed = cards.map((r) => {
      const k = typeof kind === "function" ? kind(r) : kind;
      return [r, k, Number(r.item_id ?? r.id), k === "aux" ? "" : String(r.grade_ticker || r.ticker || "")];
    });
    const asked = new Map(keyed.map(([, ...k]) => [keyOf(...k), k]));
    const found = (await env.DB.prepare(CURRENT_SQL).bind(JSON.stringify([...asked.values()])).all()).results || [];
    const lines = new Map(found.map((l) => [keyOf(l.kind, l.item_id, l.ticker), l]));
    const watch = cardWatchOn(env);
    for (const [r, ...k] of keyed) {
      const l = lines.get(keyOf(...k));
      if (!l) continue;
      r.card_line = l.line;
      if (r.headline !== l.headline) r.card_headline = l.headline;
      if (watch && l.watch) r.card_watch = l.watch;
    }
  } catch (e) {
    console.warn("card lines unavailable", e?.name || "Error");
  }
  return rows;
}

// The cards of a brief (brief.js buildBrief, or its stored copy).
export async function addBriefLines(env, brief) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const own = [...list(brief?.leads_digests).flatMap((g) => list(g?.items)), ...list(brief?.counterparty)].map((r) => [r, "coverage"]);
  const others = [...list(brief?.competitors?.by_ticker).flatMap((g) => list(g?.items)), ...list(brief?.competitors?.below), ...list(brief?.industry?.items), ...list(brief?.industry?.below)]
    .map((r) => [r, r?.pipeline === "coverage" ? "coverage" : "aux"]);
  const kinds = new Map([...own, ...others]);
  await addLines(env, [...kinds.keys()], (r) => kinds.get(r));
  return brief;
}
