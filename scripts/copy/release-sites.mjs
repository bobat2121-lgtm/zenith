// Which place on the web is a company's own channel, for a private copy's covered.json (channels) and its earnings watch.
// A source's channel is the whole domain it is read from (scripts/sync-covered.mjs buildChannels, as in the main Zenith).
// Two kinds of website are nobody's own:
//   a release site    worker/src/release-sites.js: wires, portals, platforms of investor pages
//   a shared host     rows of more than one covered company are read from it
// A row there has a channel only when it names a place that is its company's alone, and the channel is then that place:
//   "acme.example-platform.com"      a subdomain: the company's on a platform, or one that bears its name elsewhere
//   "www.example.com/acme/news/"     a path: config.linkPrefix, where the articles are, with the company's name in it
// The address of a list page is not enough ("/quote/ACME"): the articles it links to stand among everybody's.
import { buildChannels } from "../sync-covered.mjs";
import { hostOf, regDomain } from "../../worker/src/domain.js";
import { PLAIN_LABEL, releaseSiteOf, tenantHost } from "../../worker/src/release-sites.js";

const squash = (s) => String(s ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
// Words of a name that many companies share.
const COMMON = new Set(("the and inc corp corporation company companies group holding holdings limited ltd plc llc trust fund partners international global national american "
  + "united first new systems technologies technology solutions services industries energy power financial finance capital bank media communications health healthcare medical "
  + "news press markets market releases release wire wires newswire stock stocks").split(" "));
const wordsOf = (r) => [...new Set(`${r.name} ${r.entity}`.normalize("NFKD").toLowerCase().split(/[^a-z0-9]+/))].filter((w) => w.length >= 3 && !COMMON.has(w));
// Whether a label of a host or a part of a path bears the company's name or ticker.
const bears = (part, r) => {
  const p = squash(part);
  return p.length > 0 && (p === squash(r.ticker) || (p.length >= 3 && p === squash(r.name)) || wordsOf(r).some((w) => p.startsWith(w)));
};
const bare = (host) => host.replace(/^www\./, "");
const prefixOf = (r) => { try { return r.config?.linkPrefix ? new URL(r.config.linkPrefix, r.endpoint) : null; } catch { return null; } };
const add = (map, k, v) => map.set(k, (map.get(k) ?? new Set()).add(v));

// list: gen-sources.mjs's rows with their key: every one, so that a feed filtered by words counts too. mine(row): whether a
// row can have a channel at all. -> { key: domain, host or host and path }, keys sorted
export function ownChannels(list, mine = () => true) {
  const who = (r) => r.ticker ?? r.entity, web = list.filter((r) => r.endpoint), on = (r) => bare(hostOf(r.endpoint));
  const covered = new Map(), onDomain = new Map(), users = new Map(), paths = new Map();
  for (const r of web) {
    if (r.list === "covered") { add(covered, on(r), who(r)); add(onDomain, regDomain(on(r)), who(r)); }
    if (r.list !== "program") add(users, on(r), who(r));
    const p = prefixOf(r);
    if (p) add(paths, `${bare(p.hostname)}${p.pathname}`, who(r));
  }
  const pathOf = (r) => {
    const p = prefixOf(r);
    if (!p || !p.pathname.split("/").filter(Boolean).some((s) => bears(decodeURIComponent(s), r))) return null;
    const at = `${bare(p.hostname)}${p.pathname}`;
    return [...paths].some(([other, by]) => (other.startsWith(at) || at.startsWith(other)) && [...by].some((w) => w !== who(r))) ? null : `${p.hostname}${p.pathname}`;
  };
  const place = (r, domain) => {
    const host = on(r), site = releaseSiteOf(host), alone = users.get(host)?.size === 1;
    if (site) {
      const label = host === site ? "" : host.slice(0, -site.length - 1).split(".").at(-1);
      if (alone && label && (tenantHost(host) || (!PLAIN_LABEL.test(label) && bears(label, r)) || bears(site.split(".")[0], r))) return host;
      return pathOf(r);
    }
    if ((covered.get(host)?.size ?? 0) > 1) return pathOf(r);
    return (onDomain.get(domain)?.size ?? 0) > 1 && host !== domain ? host : domain;
  };
  const all = buildChannels(list.filter(mine)), byKey = new Map(list.map((r) => [r.key, r]));
  return Object.fromEntries(Object.entries(all).map(([key, domain]) => [key, place(byKey.get(key), domain)]).filter(([, at]) => at));
}
