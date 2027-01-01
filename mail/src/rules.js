// The rule of one address: a row of the table rules, which scripts/copy/mail-lists.mjs writes from the private register. JSON,
// of one of two kinds. Both have:
//   id: "TST"                            whose list it is: a company's ticker or SEC number, or a short name
//   link_hosts: ["www.example.org"]      the websites an item's link may lead to
//   fallback_url: "https://www.example.org/lists"    for a mail without such a link
// kind "list", a body with one or several lists:
//   from: ["lists.example.org"]          the domains that must have sent it, subdomains included
//   routes: [{ match: "bridge",          left out: every mail. Else a regular expression on the subject, or a part of the
//                                        List-Id; capitals make no difference. The first route that fits is taken
//              source_key: "src_...",    the pool source the mail is filed under
//              notice: { pattern: "bulletin (\\d+)", url: "https://example.org/b/{number}" } }]   may be left out
// kind "company", one company and one source (company.js has the check):
//   source_key: "src_..."
//   names: ["Alpha Widgets"]             its full name, in each form in which a subject can begin with it
//   prefix: "Press Release:"             what the sender puts before each subject. May be left out
//   check: { own_domain: "alpha.example.com" }       the company's own domain sends it, and no other may; or
//          { domains: ["vendor.example.net"], sender: "alpha@vendor.example.net", list_id: "alpha.vendor.example.net" }
//                                        a vendor sends it: its domains, and the exact address in From (which has to be proved
//                                        itself, sender.js), the exact List-Id, or both. Left out: the sender is not known yet,
//                                        and every mail is kept for a look
//   subject_without_name: true           the subjects never name the company. Then sender or list_id, which must be that
//                                        company's alone, has to stand in check
// A row that is not exactly this is void: the mails to that address are kept and judged once the row is right. Half a rule could
// file a mail under the wrong source. No other address is touched.
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const isText = (v, max = 500) => typeof v === "string" && v.trim() !== "" && v.length <= max;

class Bad extends Error {}
const need = (ok, what) => { if (!ok) throw new Bad(what); };
const only = (o, names, what) => need(o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every((k) => names.includes(k)), what);
const isHttps = (v) => { try { const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password; } catch { return false; } };
const listOf = (v, test) => Array.isArray(v) && v.length <= 50 && v.every(test);
const isDomain = (d) => typeof d === "string" && DOMAIN.test(d);
const isAddress = (v) => { const [name, host, ...more] = String(v).split("@"); return /^[^\s@A-Z]{1,64}$/.test(name) && isDomain(host) && !more.length; };
const isKey = (v) => typeof v === "string" && /^src_[0-9a-z]{12}$/.test(v);
function expression(text, what) {
  need(isText(text), what);
  try { return new RegExp(text, "i"); } catch { throw new Bad(what); }
}

function noticeOf(notice, at) {
  if (notice === undefined) return null;
  only(notice, ["pattern", "url"], at);
  const pattern = expression(notice.pattern, `${at} pattern`);
  need(new RegExp(`${notice.pattern}|`).exec("").length === 2, `${at} pattern`); // exactly one group
  const url = (n) => String(notice.url).replaceAll("{number}", () => encodeURIComponent(n));
  need(isText(notice.url) && url("1") !== url("2") && isHttps(url("1")) && isHttps(url("2")) && new URL(url("1")).host === new URL(url("2")).host, `${at} url`);
  return { pattern, url };
}

const BOTH = ["id", "kind", "link_hosts", "fallback_url"];
function listRule(rule) {
  only(rule, [...BOTH, "from", "routes"], "rule");
  need(listOf(rule.from, isDomain) && rule.from.length, "from");
  need(Array.isArray(rule.routes) && rule.routes.length > 0 && rule.routes.length <= 50, "routes");
  const routes = rule.routes.map((r, i) => {
    const here = `route ${i + 1}`;
    only(r, ["match", "source_key", "notice"], here);
    need(isKey(r.source_key), `${here} source_key`);
    return { subject: r.match === undefined ? null : expression(r.match, `${here} match`), list: r.match?.toLowerCase() ?? null,
      source_key: r.source_key, notice: noticeOf(r.notice, `${here} notice`) };
  });
  return { from: rule.from, routes };
}
function companyRule(rule) {
  only(rule, [...BOTH, "source_key", "names", "prefix", "check", "subject_without_name"], "rule");
  need(isKey(rule.source_key), "source_key");
  need(listOf(rule.names, (n) => isText(n, 200) && /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(n)) && rule.names.length, "names");
  need(rule.prefix === undefined || isText(rule.prefix, 100), "prefix");
  need(rule.subject_without_name === undefined || rule.subject_without_name === true, "subject_without_name");
  const check = rule.check ?? {};
  if (rule.check !== undefined) {
    only(rule.check, ["own_domain", "domains", "sender", "list_id"], "check");
    need(check.own_domain === undefined ? listOf(check.domains, isDomain) && check.domains.length : isDomain(check.own_domain) && check.domains === undefined, "check domains");
    need(check.sender === undefined || isAddress(check.sender), "check sender");
    need(check.list_id === undefined || (isText(check.list_id) && /^[^\s<>A-Z]+$/.test(check.list_id)), "check list_id");
    const exact = check.sender ?? check.list_id;
    need(exact || (check.own_domain && !rule.subject_without_name), "check needs sender or list_id");
  }
  return { source_key: rule.source_key, names: rule.names, prefix: rule.prefix ?? null, unnamed: Boolean(rule.subject_without_name), notice: null,
    from: check.own_domain ? [check.own_domain] : check.domains ?? [], sender: check.sender ?? null, list_id: check.list_id ?? null };
}

// { rule } or { problem }, which names the place ("route 1 match") and never a value.
export function readRule(address, text) {
  try {
    let rule = null;
    try { rule = JSON.parse(text); } catch { /* named below */ }
    need(rule && typeof rule === "object", "not a rule");
    need(isAddress(address), "address");
    need(isText(rule.id, 60), "id");
    need(["list", "company"].includes(rule.kind), "kind");
    need(listOf(rule.link_hosts, isDomain), "link_hosts");
    need(isText(rule.fallback_url) && isHttps(rule.fallback_url) && !rule.fallback_url.includes("#"), "fallback_url");
    return { rule: { to: address, id: rule.id, kind: rule.kind, link_hosts: rule.link_hosts, fallback_url: rule.fallback_url, ...(rule.kind === "list" ? listRule(rule) : companyRule(rule)) } };
  } catch (e) {
    if (e instanceof Bad) return { problem: e.message };
    throw e;
  }
}
