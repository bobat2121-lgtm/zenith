// The pages this Zenith never opens. Some websites allow their headlines to be read and not their articles: a private copy
// names them, by host (never_open in its copy.json: that host and everything under it) and by source (headline_only on a row
// of its sources.json: the pages the source links to, wherever they are). Both lists come with the build
// (no-open.generated.js) and are empty in the main Zenith, where nothing here changes anything.
//
// An item of such a page is final at once, with the status HEADLINE_ONLY: no request, no retry, no wait. It is graded on its
// headline and the feed's own text, when the feed gave any, and its claim carries no_open, so the grader does not open it.
//
// Every request for a page passes one of these, which check each address they are about to ask, redirects included:
//   open-page.js openPageAt (excerpt.js: coverage and auxiliary page text, retries, golden documents; bill-lines.js: a bill's
//   official text)   fetch-capped.js fetchCapped, handed hostClosed by each caller (the earnings watch, links pasted there)
//   safe-fetch.js safeFetch (Add news)   rec-probes.js probeFetch (the places Add news looks for, the recommender)
// Only recall-standing.js does not: it reads one index of sec.gov, which cannot be on the list. A new way to fetch a page has to
// ask too (test/no-open.test.js finds one that does not).
import { NO_OPEN } from "./no-open.generated.js";

export const HEADLINE_ONLY = "headline_only";

// lists: those of the build. The scripts that make a build pass the ones they are about to write.
export function hostClosed(host, lists = NO_OPEN) {
  if (!lists.hosts.length) return false;
  const h = String(host ?? "").trim().toLowerCase().replace(/\.+$/, "");
  return h !== "" && lists.hosts.some((d) => h === d || h.endsWith(`.${d}`));
}
export function urlClosed(url, lists = NO_OPEN) {
  if (!lists.hosts.length) return false;
  try { return hostClosed(new URL(String(url)).hostname, lists); } catch { return false; }
}
export const sourceClosed = (key, lists = NO_OPEN) => lists.sources.length > 0 && key != null && lists.sources.includes(String(key));
// row: { source_key, url }. Whether its page is never opened.
export const headlineOnly = (row, lists = NO_OPEN) => sourceClosed(row?.source_key, lists) || urlClosed(row?.url, lists);

// Whether a typed address is a page that is never opened: by its host, or because a closed source brought it.
const BROUGHT_SQL = `SELECT 1 AS x FROM items WHERE source_key IN (SELECT value FROM json_each(?1)) AND url = ?2
  UNION ALL SELECT 1 FROM aux_items WHERE source_key IN (SELECT value FROM json_each(?1)) AND url = ?2 LIMIT 1`;
export async function addressClosed(db, url) {
  if (urlClosed(url)) return true;
  return NO_OPEN.sources.length > 0 && Boolean(await db.prepare(BROUGHT_SQL).bind(JSON.stringify(NO_OPEN.sources), String(url)).first());
}

// A claimed item whose page is never opened, or whose read ended at such a website, says so. Else nothing is added.
export function markNoOpen(items) {
  for (const it of items) if (headlineOnly(it) || it.excerpt_status === HEADLINE_ONLY) it.no_open = true;
  return items;
}
