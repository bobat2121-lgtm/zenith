// The pages this Zenith never opens. Some websites allow their headlines to be read and not their articles: a private copy
// names them, by host (never_open in its copy.json: that host and everything under it) and by source (headline_only on a row
// of its sources.json: the pages its own items link to, on any host; an address that an open source brings too is read for that
// source's item, but never for a typed link: closed-address.js addressClosed). Both lists come with the build
// (no-open.generated.js) and are empty in the main Zenith, where nothing here changes anything.
//
// An item of such a page is final at once, with the status HEADLINE_ONLY: no request, no retry, no wait. It is graded on its
// headline and the feed's own text, when the feed gave any, and its claim carries no_open, so the grader does not open it.
//
// Every request for a page passes one of these, which check each address they are about to ask, redirects included:
//   open-page.js openPageAt (excerpt.js: coverage and auxiliary page text, retries, golden documents; bill-lines.js: a bill's
//   official text)   fetch-capped.js fetchCapped, handed hostClosed by its callers, and a pasted link's addressClosed (the earnings
//   watch); its requests for www.sec.gov alone pass nothing, because that host cannot be on the list
//   safe-fetch.js safeFetch (Add news)   rec-probes.js probeFetch (the places Add news looks for, the recommender)
// Only recall-standing.js does not: it reads one index of sec.gov, which cannot be on the list. A new way to fetch a page has to
// ask too (test/no-open.test.js finds one that does not), and one that starts from a typed link has to ask closed-address.js about each
// address (ask.js openPage, ask-find.js politeReader, earnings-tick.js pasteOne, rec-probes.js recProbeRoute).
import { NO_OPEN } from "./no-open.generated.js";

export const HEADLINE_ONLY = "headline_only";
// The status of an article whose text a person pasted because its page is not opened (Add news): it has a text, and its page stays closed.
export const PASTED_ONLY = "pasted_only";
const NOT_OPENED = new Set([HEADLINE_ONLY, PASTED_ONLY]);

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

// The one rule of every claim: a stored item is not opened when its page is closed, or when its read ended at a closed one (a short
// link's own address does not say so, its status does). item: { source_key, url, excerpt_status }.
export const neverOpen = (item) => NOT_OPENED.has(item?.excerpt_status) || headlineOnly(item);

// The status a stored row (alias a) was read with, as neverOpen takes it. An Auxiliary row's page has a status of its own.
export const readAsSql = (kind, a = "") => (kind === "aux" ? `CASE WHEN ${a}page_status = '${HEADLINE_ONLY}' THEN ${a}page_status ELSE ${a}excerpt_status END` : `${a}excerpt_status`);

// A claimed item that is never opened says so. Else nothing is added.
export function markNoOpen(items) {
  for (const it of items) if (neverOpen(it)) it.no_open = true;
  return items;
}
