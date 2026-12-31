// The rules, from the secret MAIL_RULES (JSON), a list of:
//   { to: "tst-list@example.com",          the address the mail came to
//     from: ["lists.example.org"],         the domains that must have sent it, subdomains included
//     routes: [{ match: "bridge",          left out: every mail. Else a regular expression on the subject, or a part of the
//                                          List-Id; capitals make no difference. The first route that fits is taken
//                source_key: "src_...",    the pool source the mail is filed under
//                notice: { pattern: "bulletin (\\d+)", url: "https://example.org/b/{number}" } }],   may be left out
//     link_hosts: ["www.example.org"],     the websites an item's link may lead to
//     fallback_url: "https://www.example.org/lists" }   for a mail without such a link
// Anything that is not exactly this makes the whole secret void: then no mail is filed and all are kept, and they are
// judged once the secret is right. Half a rule could file a mail under the wrong source.
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const isText = (v, max = 500) => typeof v === "string" && v.trim() !== "" && v.length <= max;

class Bad extends Error {}
const need = (ok, what) => { if (!ok) throw new Bad(what); };
const only = (o, names, what) => need(o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every((k) => names.includes(k)), what);
const isHttps = (v) => { try { const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password; } catch { return false; } };
const listOf = (v, test) => Array.isArray(v) && v.length <= 50 && v.every(test);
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

function ruleOf(rule, at) {
  only(rule, ["to", "from", "routes", "link_hosts", "fallback_url"], at);
  const [name, host, ...more] = String(rule.to).split("@");
  need(/^[^\s@A-Z]{1,64}$/.test(name) && DOMAIN.test(host ?? "") && !more.length, `${at} to`);
  need(listOf(rule.from, (d) => DOMAIN.test(d)) && rule.from.length, `${at} from`);
  need(listOf(rule.link_hosts, (d) => DOMAIN.test(d)), `${at} link_hosts`);
  need(isText(rule.fallback_url) && isHttps(rule.fallback_url) && !rule.fallback_url.includes("#"), `${at} fallback_url`);
  need(Array.isArray(rule.routes) && rule.routes.length > 0 && rule.routes.length <= 50, `${at} routes`);
  const routes = rule.routes.map((r, i) => {
    const here = `${at} route ${i + 1}`;
    only(r, ["match", "source_key", "notice"], here);
    need(typeof r.source_key === "string" && /^src_[0-9a-z]{12}$/.test(r.source_key), `${here} source_key`);
    return { subject: r.match === undefined ? null : expression(r.match, `${here} match`), list: r.match?.toLowerCase() ?? null,
      source_key: r.source_key, notice: noticeOf(r.notice, `${here} notice`) };
  });
  return { to: rule.to, from: rule.from, routes, link_hosts: rule.link_hosts, fallback_url: rule.fallback_url };
}

// { rules: Map by address } or { problem }, which names the place ("rule 1 from") and never a value.
export function readRules(text) {
  try {
    let list = null;
    try { list = JSON.parse(text); } catch { /* named below */ }
    need(Array.isArray(list) && list.length > 0 && list.length <= 100, text ? "not a list of rules" : "missing");
    const rules = new Map(list.map((r, i) => ruleOf(r, `rule ${i + 1}`)).map((r) => [r.to, r]));
    need(rules.size === list.length, "an address twice");
    return { rules };
  } catch (e) {
    if (e instanceof Bad) return { problem: e.message };
    throw e;
  }
}

// The rules, or null when the secret is missing or wrong. Read once for each value the secret has had here, and told once.
let last = null;
export function rulesOf(env) {
  const text = env.MAIL_RULES ?? "";
  if (last?.text !== text) {
    last = { text, ...readRules(text) };
    if (last.problem) console.error("mail rules void:", last.problem);
  }
  return last.rules ?? null;
}
