// Whether an address that is typed, or that a typed one leads to, is a page that is never opened (no-open.js): Add news and its
// search for news like an added article, a link pasted for the earnings watch, and the recommender's test of one address.
// It imports no list of sources, so a script can load the earnings modules, which stand on it.
import { NO_OPEN } from "./no-open.generated.js";
import { urlClosed } from "./no-open.js";
import { NEWS_FORM_ROWS, cleanUrl, formsOf, noFragment, urlOf } from "./page-address.js";

// Whether a source whose pages are never opened brought this address, in any form of it, collected or stored. A fragment
// never reaches a website, so one never makes it another page here.
const CLOSED_ROWS = ["items", "aux_items"].map((t) => `SELECT url FROM ${t} WHERE source_key IN (SELECT value FROM json_each(?3)) AND url >= ?1 AND url < ?2 ORDER BY url LIMIT ${NEWS_FORM_ROWS}`);
export async function unopened(env, link) {
  if (!NO_OPEN.sources.length) return false;
  const clean = noFragment(cleanUrl(link)).replace(/^([^/?#]+)\.(?=[/?#]|$)/, "$1");
  if (!urlOf(clean)) return false;
  const keys = JSON.stringify(NO_OPEN.sources), starts = formsOf(clean);
  const at = (db, sqls) => db.batch(sqls.flatMap((sql) => starts.map((s) => db.prepare(sql).bind(s, `${s}\u{10FFFF}`, keys))));
  const res = await Promise.all([at(env.DB, CLOSED_ROWS), ...(env.NEWS ? [at(env.NEWS, CLOSED_ROWS.slice(0, 1))] : [])]);
  return res.flat().some((x) => (x.results || []).some((r) => noFragment(cleanUrl(r.url)) === clean));
}
// Whether a typed address, or one it leads to, is a page that is never opened: by its host, or because a closed source brought it.
export const addressClosed = async (env, url) => urlClosed(url) || await unopened(env, url);
// The same for a reader that goes on without an answer: an address that cannot be looked up is not opened.
export const keptShut = (env) => (url) => addressClosed(env, url).catch(() => true);
