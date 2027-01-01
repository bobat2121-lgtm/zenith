// The e-mail lists that zenith-mail files (README, "E-mail lists"), from one private register to its rules, checked against every copy.
//   node scripts/copy/mail-lists.mjs --register=<file> --folder=<dir> [--apply]
//       Reads the register, every copy's sources.json and never_open, the live subscriptions of the feed and the live rules. Prints
//       each list with its key, the copies that should get it, those that do and what is missing; the rows that sources.json still
//       needs; and for each new address the one command that leads it to zenith-mail. This script never touches Email Routing.
//       --apply writes the rules that are new or changed, and has the kept mails to those addresses judged again, which a dry run
//       names by number and subject. A sign-up that waits to be confirmed stays what it is: only --file or --again has it judged again.
//   ... --status [--subjects]
//       What came in for each list: counts, reasons and ages, sign-ups that wait to be confirmed, rules that are void. --subjects
//       adds number, subject, sender, List-Id and proof of the mails that were kept, which is what a company's check is made from.
//   ... --file=<mail number> [--apply]
//       One kept mail that is a release after all (digest, confirm or company_name): judged again without those three checks. Its sender
//       or List-Id still has to fit.
//   ... --again=<mail number or its address in the pool> [--apply]
//       One mail judged again by its rule as it is now, also one that was filed, or let pass with --file.
// --folder: the folder of any copy, or zenith-ops beside them. The register is one JSON file outside every repo:
//   { "entries": [{
//     id            whose list it is. Of a company its ticker or its SEC number (digits); of any other list a short name. It stays for
//                   good: a ticker can change, and then the address counts as another company's. The SEC number never does
//     kind          "company": one company, one source. "list": a body such as a grid operator, with one or several lists
//     signup_page   where the list is ordered
//     address       where its mails come in, private and unguessable. One address is one entry's for good
//     link_hosts, fallback_url       as in a rule (mail/src/rules.js)
//     copies        ids of the copies that should get it
//     retired       "2026-01-31": over since then. The entry stays, so that its address is never given to another
//     note          any words, may be left out
//   a company also:
//     names, check, prefix, subject_without_name     as in a rule. Without check every mail is kept, until the first ones were looked at
//     page          the page that makes the source key. What stands behind "#" does not count
//     website       its host, which has to be on never_open of each copy that gets the list
//     headline_only true: no page that its mails link to is opened, on any website. May be left out
//   any other list also:
//     name, from    its name; the domains that send it
//     routes        [{ match, notice, page, copies }]: match and notice as in a rule, copies only where they differ from the entry's }] }
// Nothing is written, not even with --apply, while one mail could reach a wrong copy: planOf has the checks.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { beginsWith } from "../../mail/src/company.js";
import { readRule } from "../../mail/src/rules.js";
import { regDomain } from "../../worker/src/domain.js";
import { NAME_SUFFIXES, normalizeName } from "../../worker/src/entity-names.js";
import { hostClosed } from "../../worker/src/no-open.js";
import { releaseSiteOf } from "../../worker/src/release-sites.js";
import { COPY_RE, Stop, WRANGLER, copiesUnder, d1, folderOf, gitTreeOf, parseArgs, runScript, topOf, wranglerFor } from "./common.mjs";
import { HOST } from "./gen-sources.mjs";
import { POOL_DB } from "./pool.mjs";
import { canonicalEndpoint, sourceKey } from "./source-key.mjs";

export const MAIL_DB = "zenith-mail-db";
const FEED_DB = "zenith-feed-db", WORKER = "zenith-mail";
const LANE = "covered_release"; // as the company's other newsroom rows: covered, with its ticker, alerts at once

const BOTH = ["id", "kind", "signup_page", "address", "link_hosts", "fallback_url", "copies", "retired", "note"];
const FIELDS = { company: [...BOTH, "names", "check", "prefix", "subject_without_name", "page", "website", "headline_only"], list: [...BOTH, "name", "from", "routes"] };
const TICKER = /^[A-Z][A-Z0-9.]{0,9}$/, CIK = /^[1-9]\d{0,9}$/, NAME = /^[a-z][a-z0-9_-]{1,39}$/;
const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const areCopies = (v) => Array.isArray(v) && v.every((c) => COPY_RE.test(c)) && new Set(v).size === v.length;
const keyOf = (page) => sourceKey({ adapter: "mail", endpoint: page, config: {} });
const pick = (o, names) => Object.fromEntries(names.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const under = (a, b) => a === b || a.endsWith(`.${b}`);
// A page without what makes no other page: what stands behind "#", a "/" at the end, the order of its query and how letters are written.
function samePage(page) {
  const u = new URL(canonicalEndpoint({ endpoint: page })), plain = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  return `${u.host}${plain(u.pathname).replace(/\/$/, "")}?${[...u.searchParams].map((p) => p.join("=")).sort().join("&")}`;
}
// A name without the legal form at its end.
function endless(name) {
  const words = name.trim().split(/\s+/);
  while (words.length > 1 && NAME_SUFFIXES.includes(words.at(-1).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""))) words.pop();
  return words.join(" ").replace(/[\s,&]+$/, "");
}
const many = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

// --- The register ---------------------------------------------------------------------------------------------------
// The row of the table rules that an entry stands for.
export function ruleOf(e) {
  const both = pick(e, ["id", "kind", "link_hosts", "fallback_url"]);
  return JSON.stringify(e.kind === "company" ? { ...both, source_key: keyOf(e.page), ...pick(e, ["names", "prefix", "check", "subject_without_name"]) }
    : { ...both, from: e.from, routes: e.routes.map((r) => ({ ...pick(r, ["match", "notice"]), source_key: keyOf(r.page) })) });
}

// One entry's own problem, or null.
function entryProblem(e) {
  if (!FIELDS[e.kind]) return 'kind must be "company" or "list"';
  const odd = Object.keys(e).find((k) => !FIELDS[e.kind].includes(k));
  if (odd) return `has a field nobody reads: ${odd}`;
  if (e.kind === "company" ? !TICKER.test(e.id) && !CIK.test(e.id) : !NAME.test(e.id)) return e.kind === "company" ? "id must be its ticker or its SEC number" : "id must be a short name of small letters";
  if (!areCopies(e.copies)) return "copies must be a list of ids such as a00";
  if (e.retired !== undefined && !/^\d{4}-\d\d-\d\d$/.test(e.retired)) return "retired must be a day such as 2026-01-31, or left out";
  if (e.retired && e.copies.length) return "is retired, so copies must be empty";
  try { new URL(e.signup_page); } catch { return "signup_page is not an address"; }
  if (e.kind === "company") {
    if (e.headline_only !== undefined && e.headline_only !== true) return "headline_only must be true, or left out";
    if (!HOST.test(e.website) || regDomain(`www.${e.website}`) === `www.${e.website}` || e.website.startsWith("www.")) return "website must be a plain host such as example.com";
  } else {
    if (typeof e.name !== "string" || !e.name.trim()) return "has no name";
    if (!Array.isArray(e.routes) || !e.routes.every(isMap)) return "routes must be a list";
    for (const r of e.routes) {
      const extra = Object.keys(r).find((k) => !["match", "notice", "page", "copies"].includes(k));
      if (extra) return `a route has a field nobody reads: ${extra}`;
      if (r.copies !== undefined && !areCopies(r.copies)) return "a route's copies must be a list of ids such as a00";
      if (e.retired && r.copies?.length) return "is retired, so copies must be empty";
    }
  }
  let rule;
  try { rule = ruleOf(e); } catch (x) { return `page: ${x.message}`; }
  const { problem } = readRule(e.address, rule);
  return problem ? `makes no rule: ${problem}` : null;
}

export function readRegister(text) {
  let entries;
  try { entries = JSON.parse(text).entries; } catch { throw new Stop("the register is not valid JSON"); }
  if (!Array.isArray(entries) || !entries.every(isMap)) throw new Stop('the register must be {"entries": [...]}');
  const problems = entries.flatMap((e, i) => { const p = entryProblem(e); return p ? [`entry ${i + 1} (${typeof e.id === "string" ? e.id : "no id"}) ${p}`] : []; });
  if (problems.length) throw new Stop(`the register has ${many(problems.length, "problem")}:\n  ${problems.join("\n  ")}`);
  return entries;
}
const titleOf = (e) => `${e.id} (${e.name ?? e.names[0]})`;
// The sources of an entry: [{ key, page, copies }], one for each key.
function sourcesOf(e) {
  if (e.kind === "company") return [{ key: keyOf(e.page), page: e.page, copies: e.copies }];
  const out = new Map();
  for (const r of e.routes) {
    const key = keyOf(r.page), copies = r.copies ?? e.copies;
    out.set(key, { key, page: r.page, copies: [...new Set([...(out.get(key)?.copies ?? []), ...copies])].sort() });
  }
  return [...out.values()];
}

// --- The checks -----------------------------------------------------------------------------------------------------
// Two entries that could take each other's mails or share a source.
function clashes(entries, say) {
  const taken = new Map(), ids = new Map();
  const claim = (what, value, e, words) => {
    const other = taken.get(`${what} ${value}`);
    if (other && other !== e) say(`${titleOf(e)} and ${titleOf(other)} share ${words}`); else taken.set(`${what} ${value}`, e);
  };
  for (const e of entries) {
    claim("address", e.address, e, "one address: each list has its own, and one that was used before is never used again");
    if (!e.retired) { if (ids.has(e.id)) say(`${titleOf(e)} is there twice`); ids.set(e.id, e); }
  }
  // The same company may have a retired entry, with an address that is no longer good, beside the one in use.
  const pages = new Map();
  for (const e of entries) for (const { page } of sourcesOf(e)) {
    const other = pages.get(samePage(page));
    if (!other) pages.set(samePage(page), { e, page });
    else if (other.e !== e && (other.e.id !== e.id || other.e.kind !== e.kind)) say(`${titleOf(e)} and ${titleOf(other.e)} share one page${page !== other.page ? " (two spellings of it, or only what stands behind # differs)" : ""}: each source needs a page of its own`);
  }
  // Routes with one page are one source, so they must go to the same copies.
  for (const e of entries.filter((x) => x.kind === "list")) {
    const routes = new Map(), to = (r) => [...(r.copies ?? e.copies)].sort().join();
    for (const r of e.routes) {
      const at = samePage(r.page), other = routes.get(at) ?? r;
      if (other.page !== r.page || to(other) !== to(r)) say(`${titleOf(e)} has two routes with one page, in two spellings or for other copies: ${r.page}`);
      routes.set(at, other);
    }
  }
  const active = entries.filter((e) => e.kind === "company" && !e.retired && e.check);
  for (const e of active) {
    const { own_domain: own, domains, sender } = e.check;
    if (own && releaseSiteOf(own)) say(`${titleOf(e)}: ${own} sends for many companies, so it is nobody's own_domain`);
    else if (own && !sender && !under(own, e.website)) say(`${titleOf(e)}: own_domain ${own} is not its website ${e.website} nor under it. If it is the company's all the same, name its exact sender too`);
    if (sender && !(domains ?? [own]).some((d) => under(sender.split("@")[1], d))) say(`${titleOf(e)}: its sender is at none of the domains of its check, so name that domain there`);
  }
  active.forEach((a, i) => active.slice(i + 1).forEach((b) => {
    const both = `${titleOf(a)} and ${titleOf(b)}`, near = (x, y) => under(x, y) || under(y, x);
    const [da, db] = [a, b].map((e) => (e.check.own_domain ? [e.check.own_domain] : e.check.domains));
    if (!da.some((x) => db.some((y) => near(x, y)))) return;
    if (a.check.own_domain || b.check.own_domain) say(`${both} have one sending domain, and it is the own_domain of one: then it is a vendor's, and each needs its exact sender or list_id`);
    if (a.check.list_id && a.check.list_id === b.check.list_id) say(`${both} have one list_id`);
    // Whether a mail of one gets past the sender check of the other. Then the name has to tell them apart.
    for (const [x, y] of [[a, b], [b, a]]) {
      if (x.check.list_id || (y.check.sender && y.check.sender !== x.check.sender)) continue;
      if (x.subject_without_name) say(`${titleOf(x)} has subject_without_name, and ${titleOf(y)} may have the same sender: it needs its list_id`);
      else for (const n of x.names) for (const m of y.names) if (beginsWith(m, n)) say(`"${m}" of ${titleOf(y)} begins with "${n}" of ${titleOf(x)}, and both may have one sender: ${titleOf(x)} needs its list_id`);
    }
  }));
}

// A company's names against those of every other company in the copies' lists: where the sender does not tell them apart, a name must not
// begin another's. Two entries with a check are left to clashes, which knows both senders. -> what is only to be looked at.
function nameClashes(entries, copies, { say, isOf, coveredBy }) {
  const look = new Set(), companies = entries.filter((e) => e.kind === "company" && !e.retired), all = copies.flatMap((c) => c.rows.filter((r) => typeof r?.name === "string").map((r) => ({ c, r })));
  const spelled = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  // The rows of an entry's company: by its id, those of that entity in the same copy, and those of that name. With another ticker the name
  // has to be the same to its end, and it is pointed out: "Alpha Inc." and "Alpha Holdings Ltd." can be two companies.
  const mine = new Map(companies.map((e) => {
    const own = all.filter(({ r }) => isOf(e, r)), called = own.length ? own.map(({ r }) => r.name) : [e.names[0]], names = new Set(called.map(normalizeName)), whole = new Set(called.map(spelled));
    const entities = new Set(own.map(({ c, r }) => `${c.copy} ${r.entity}`)), tickers = new Set([CIK.test(e.id) ? null : e.id, ...own.map(({ r }) => r.ticker)].filter(Boolean));
    return [e, new Set(all.filter(({ c, r }) => {
      if (isOf(e, r) || entities.has(`${c.copy} ${r.entity}`)) return true;
      if (!names.has(normalizeName(r.name))) return false;
      if (!r.ticker || !tickers.size || tickers.has(r.ticker)) return true;
      if (whole.has(spelled(r.name))) look.add(`"${r.name}" (${c.copy}) has the ticker ${r.ticker}, and is taken for ${titleOf(e)} because its name is the same`);
      return whole.has(spelled(r.name));
    }))];
  }));
  for (const e of companies) {
    const covered = copies.map((c) => coveredBy(e, c)?.name).filter(Boolean), led = e.prefix && all.find((x) => !mine.get(e).has(x) && beginsWith(e.prefix, endless(x.r.name)));
    if (led) look.add(`the prefix of ${titleOf(e)} begins with another company's name, "${led.r.name}"`);
    if (!e.subject_without_name) for (const n of e.names) {
      const short = endless(n);
      if (short !== n && !e.names.some((m) => beginsWith(short, m))) look.add(`${titleOf(e)}: a subject that leaves out or writes otherwise what ends "${n}" is kept: add "${short}" to names`);
      if (covered.length && !covered.some((name) => beginsWith(name, n) || normalizeName(n).includes(normalizeName(name)))) look.add(`"${n}" of ${titleOf(e)} is not the name it is covered under, "${covered[0]}": whatever begins with it is filed as its release`);
    }
    if (e.subject_without_name && e.check && !e.check.list_id) look.add(`every mail from ${e.check.sender} to the address of ${titleOf(e)} is filed, whatever company it names: right only if that sender is its alone; else it needs its list_id`);
    if (e.check?.list_id || e.check?.own_domain || e.subject_without_name) continue;
    const others = companies.filter((o) => o !== e), known = others.filter((o) => e.check && o.check).map((o) => mine.get(o));
    const names = [...all.filter((x) => !mine.get(e).has(x) && !known.some((rows) => rows.has(x))).map(({ c, r }) => ({ name: r.name, whose: `(${c.copy})` })),
      ...others.filter((o) => !(e.check && o.check)).flatMap((o) => o.names.map((name) => ({ name, whose: `of ${titleOf(o)}` })))];
    for (const n of e.names) {
      for (const { name, whose } of names) if (beginsWith(name, n)) {
        const text = `"${name}" ${whose} begins with "${n}" of ${titleOf(e)}: with the sender alone to tell them apart, ${e.id} needs its list_id, or subject_without_name when that sender is its alone. If it is the same company, spell its name alike in both copies`;
        if (e.check) say(text); else look.add(text);
      }
      const longer = covered.find((name) => normalizeName(name).startsWith(`${normalizeName(n)} `));
      if (longer) look.add(`"${n}" is shorter than the name it is covered under, "${longer}": every company whose name begins so passes`);
    }
  }
  return [...look];
}

// What is, against what should be. copies: [{ copy, rows, neverOpen }]. subs: the feed's subscriptions that are not removed. live: the
// rows of the table rules. -> { lists, changed, gone, fresh, look }, or a Stop with everything that is wrong. look: what may be wrong.
export function planOf({ entries, copies, subs, live }) {
  const problems = [], say = (p) => { if (!problems.includes(p)) problems.push(p); };
  clashes(entries, say);
  const of = new Map(copies.map((c) => [c.copy, c])), sources = new Map(); // key -> { e, page, copies }
  for (const e of entries) for (const s of sourcesOf(e)) if (!sources.has(s.key) || !e.retired) sources.set(s.key, { ...s, e });

  const isOf = (e, r) => (CIK.test(e.id) ? r?.adapter === "edgar" && Number(r.config?.cik) === Number(e.id) : r?.ticker === e.id);
  const coveredBy = (e, c) => c.rows.find((r) => r?.list === "covered" && isOf(e, r));
  for (const e of entries) for (const id of new Set(sourcesOf(e).flatMap((s) => s.copies))) {
    const c = of.get(id), own = c && e.kind === "company" ? coveredBy(e, c) : null;
    if (!c) say(`${titleOf(e)} is for ${id}, and there is no such copy`);
    else if (e.kind === "company" && !own) say(`${titleOf(e)} is for ${id}, which does not cover it`);
    else if (own && !e.names.some((n) => beginsWith(own.name, n))) say(`${titleOf(e)}: ${id} covers ${e.id} under the name "${own.name}", which begins with none of its names: is it the same company?`);
  }
  const look = nameClashes(entries, copies, { say, isOf, coveredBy });
  // Every copy that has a mail source, in its list or live, against the register.
  const mailKeys = new Set(sources.keys());
  for (const c of copies) for (const r of c.rows.filter((x) => x?.adapter === "mail")) {
    let key;
    try { key = sourceKey(r); } catch (x) { say(`${c.copy} has a mail row that cannot be used: ${x.message}`); continue; }
    mailKeys.add(key);
    const s = sources.get(key), own = s?.e.kind === "company" ? coveredBy(s.e, c) : null;
    if (!s) say(`${c.copy} has a mail row for ${r.name} (${r.endpoint}), and no entry has that page, spelled the same`);
    else if (!s.copies.includes(c.copy)) say(`${c.copy} has a mail row for ${titleOf(s.e)}, and the register does not give it to ${c.copy}`);
    else if (own && (r.list !== "covered" || r.ticker !== own.ticker)) say(`${c.copy} has the mail row of ${titleOf(s.e)} under another company or list`);
  }
  const entryAt = new Map(entries.map((e) => [e.address, e]));
  for (const { address, rule } of live) {
    const e = entryAt.get(address);
    let was = {};
    try { was = JSON.parse(rule) ?? {}; } catch { /* a void row: written again below */ }
    if (!e) say(`zenith-mail has a rule of ${was.id ?? "a list"} for an address that the register does not have: put its entry back, with retired when it is over`);
    else if (was.id !== undefined && was.id !== e.id) say(`the address of ${titleOf(e)} was ${was.id}'s: a new list needs a new address`);
    for (const key of [was.source_key, ...(Array.isArray(was.routes) ? was.routes.map((r) => r?.source_key) : [])]) if (key) mailKeys.add(key);
  }
  for (const { copy_id, source_key } of subs) {
    const s = sources.get(source_key);
    if (mailKeys.has(source_key) && !s?.copies.includes(copy_id)) say(`${copy_id} gets ${s ? titleOf(s.e) : source_key} live, and the register does not give it to ${copy_id}: publish ${copy_id} without it first`);
  }
  if (problems.length) throw new Stop(`${many(problems.length, "problem")}, so nothing was written:\n  ${problems.join("\n  ")}`);

  const active = entries.filter((e) => !e.retired), has = new Map(live.map((r) => [r.address, r.rule]));
  const lists = active.flatMap((e) => sourcesOf(e).map(({ key, page, copies: should }) => {
    const on = subs.filter((s) => s.source_key === key), gets = on.filter((s) => s.status !== "paused").map((s) => s.copy_id).sort(), missing = [], rows = [];
    for (const id of should) {
      const c = of.get(id), row = c.rows.find((r) => r?.adapter === "mail" && sourceKey(r) === key), own = e.kind === "company" ? coveredBy(e, c) : null;
      if (!row) { missing.push(`${id} has no row for it`); rows.push({ copy: id, row: rowFor(e, page, own) }); }
      else if (!gets.includes(id)) missing.push(on.some((s) => s.copy_id === id) ? `${id} has paused it` : `${id} has the row, and it is not live: publish ${id}`);
      if (own && !hostClosed(e.website, { hosts: c.neverOpen })) missing.push(`never_open of ${id} lacks ${e.website}`);
      if (own && row && row.closed_site !== e.website) missing.push(`the row of ${id} lacks closed_site: ${e.website}`);
      if (row && e.headline_only && !row.headline_only) missing.push(`the row of ${id} lacks headline_only: true`);
    }
    return { e, key, should, gets, missing, rows };
  }));
  return { lists, look, changed: active.filter((e) => has.get(e.address) !== ruleOf(e)), gone: entries.filter((e) => e.retired && has.has(e.address)), fresh: active.filter((e) => !has.has(e.address)) };
}
// The row of sources.json. What only the copy knows of a list that is no company's is left for the reader to fill in.
function rowFor(e, page, own) {
  const mail = { adapter: "mail", endpoint: page, config: {} };
  if (!own) return { name: e.name, entity: "?", ticker: null, list: "?", status: "?", lane: "?", ...mail, affects: [], role: null, terms: null, headline_only: true };
  return { name: own.name, entity: own.entity, ticker: own.ticker, list: "covered", status: own.status, lane: LANE, ...mail, affects: [], role: null, terms: null, ...(e.headline_only ? { headline_only: true } : {}), closed_site: e.website };
}

// --- Writing --------------------------------------------------------------------------------------------------------
const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
// The first-poll record, which nobody else writes for a source that nobody polls: without it the feed holds the first mail back for
// ten minutes (feed/src/pull.js). Not later than a mail that is there already.
export const seedSql = (e, at) => sourcesOf(e).map(({ key }) => `INSERT OR IGNORE INTO source_seeds (key, seeded_at) VALUES (${q(key)}, COALESCE((SELECT MIN(first_seen) FROM items WHERE source_key = ${q(key)}), ${q(at)}));`);
// A kept mail to an address whose rule changed is due at once: the first ones come before the check is written. Not a sign-up that waits
// to be confirmed: it can come from the sender of the news and begin with the company's name, and would then be filed as its release.
const AGAIN = "state = 'kept' AND raw IS NOT NULL AND reason IS NOT 'confirm'", SHOWN = 200;
export const ruleSql = ({ changed, gone }, at) => [
  ...changed.flatMap((e) => [`INSERT INTO rules (address, rule, updated_at) VALUES (${[e.address, ruleOf(e), at].map(q).join(", ")}) ON CONFLICT (address) DO UPDATE SET rule = excluded.rule, updated_at = excluded.updated_at;`,
    `UPDATE mails SET next_at = ${q(at)} WHERE rcpt = ${q(e.address)} AND ${AGAIN};`]),
  ...gone.map((e) => `DELETE FROM rules WHERE address = ${q(e.address)};`)];

// One mail, looked at by the operator. file: let it pass; else its rule alone decides. Returns the lines to say.
const PASSES = ["digest", "confirm", "company_name"];
function judgeAgain({ file, mail, entries, read, write, at }) {
  const byNumber = /^[1-9]\d{0,14}$/.test(mail);
  if (!byNumber && (file || !/^https:\/\/\S+$/.test(mail))) throw new Stop(file ? "--file takes the number of one mail (--status --subjects)" : "--again takes the number of one mail, or its address in the pool");
  const found = read(`SELECT id, rcpt, state, reason, subject, raw IS NULL AS empty FROM mails WHERE ${byNumber ? `id = ${mail}` : `pool_url = ${q(mail)}`} ORDER BY id LIMIT 20`), [m] = found;
  const whose = (x) => { const e = entries.find((y) => y.address === x.rcpt); return e ? titleOf(e) : "no address of the register"; };
  if (!m) throw new Stop("there is no such mail");
  if (found.length > 1) throw new Stop(`${found.length} mails have that address, so give a number: ${found.map((x) => `${x.id} to ${whose(x)}, ${x.state}`).join("; ")}`);
  if (m.empty) throw new Stop(`mail ${m.id} is too old: its text is gone`);
  if (file && m.state !== "kept") throw new Stop(`mail ${m.id} is not kept, so there is nothing to let pass`);
  if (file && !PASSES.includes(m.reason)) throw new Stop(`mail ${m.id} is kept for ${m.reason}, which --file does not pass over`);
  write([`UPDATE mails SET released = ${file ? 1 : 0}, next_at = ${q(at)} WHERE id = ${m.id};`]);
  return [`mail ${m.id} to ${whose(m)}, ${m.state}${m.reason ? `, ${m.reason}` : ""}: ${said(m.subject)}`, file ? "filed if its sender or List-Id fits" : "its rule decides, as it is now"];
}

// --- What came in ---------------------------------------------------------------------------------------------------
const COUNTS = "SELECT rcpt, state, reason, COUNT(*) AS n, MIN(received_at) AS first, MAX(received_at) AS last FROM mails GROUP BY rcpt, state, reason ORDER BY rcpt, state, reason";
const KEPT = "SELECT id, rcpt, received_at, reason, subject, header_from, list_id, auth FROM mails WHERE state IN ('kept', 'waiting') ORDER BY id DESC LIMIT 200";
const age = (at, now) => { const m = Math.max(0, Math.round((now - Date.parse(at)) / 60_000)); return m < 120 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
const said = (s) => String(s ?? "none").replace(/\s+/g, " ").trim().slice(0, 300);
function status({ entries, live, counts, kept }, log, now) {
  const known = new Map(entries.map((e) => [e.address, e]));
  const part = (title, mine) => {
    const rows = counts.filter((r) => mine(r.rcpt)), sum = (state) => rows.filter((r) => state.includes(r.state)), filed = sum(["filed", "known"]);
    if (!title) { if (!rows.length) return; title = "to no address of the register"; }
    log(`${title}: ${filed.length ? `${filed.reduce((n, r) => n + r.n, 0)} filed, the last ${age(filed.map((r) => r.last).sort().at(-1), now)} ago` : "nothing filed yet"}`);
    for (const r of sum(["kept", "waiting"])) log(`  ${r.reason === "confirm" ? "sign-up to confirm" : `${r.state}, ${r.reason ?? "not judged yet"}`}: ${r.n}, ${r.n === 1 ? "" : `${age(r.first, now)} to `}${age(r.last, now)} old`);
    for (const r of (kept ?? []).filter((x) => mine(x.rcpt))) log(`    mail ${r.id}, ${age(r.received_at, now)} old, ${r.reason ?? "not judged yet"}: ${said(r.subject)}\n      from ${said(r.header_from)}; list ${said(r.list_id)}; ${said(r.auth)}`);
  };
  for (const e of entries) {
    const row = live.find((r) => r.address === e.address), problem = row && readRule(row.address, row.rule).problem;
    if (problem) log(`VOID: the rule of ${titleOf(e)}: ${problem}`);
    if (e.retired && !counts.some((r) => r.rcpt === e.address)) continue;
    part(`${titleOf(e)}${e.retired ? ", retired" : !row ? ", no rule yet" : e.kind === "company" && !e.check ? ", no check yet" : ""}`, (a) => a === e.address);
  }
  for (const r of live) if (!known.has(r.address)) log(`a rule for an address that the register does not have${readRule(r.address, r.rule).problem ? ", and it is VOID" : ""}`);
  part(null, (a) => !known.has(a));
}

// --- The script -----------------------------------------------------------------------------------------------------
function readCopies(folder) {
  return copiesUnder(topOf(folder)).map(({ copy, folder: at, config }) => {
    const file = join(at, "sources.json");
    let rows = [];
    if (existsSync(file)) try { rows = JSON.parse(readFileSync(file, "utf8")).rows; } catch { rows = null; }
    if (!Array.isArray(rows)) throw new Stop(`${folderOf(copy)}: sources.json cannot be read`);
    return { copy, rows, neverOpen: config.never_open ?? [] };
  });
}

export function main(argv, io) {
  const args = parseArgs(argv, { values: ["register", "file", "again"], flags: ["status", "subjects", "apply"] }), now = io.now?.() ?? Date.now(), at = new Date(now).toISOString();
  if (!args.folder) throw new Stop("--folder=<dir> is required: any copy's, or zenith-ops");
  if (!args.register) throw new Stop("--register=<file> is required");
  const mail = args.file ?? args.again;
  if (args.status && (args.apply || mail !== undefined)) throw new Stop("--status only reads");
  if (args.file !== undefined && args.again !== undefined) throw new Stop("--file or --again, one of the two");
  if (args.subjects && !args.status) throw new Stop("--subjects goes with --status");
  const file = resolve(args.register);
  if (!existsSync(file)) throw new Stop("--register names no file that is there");
  if (gitTreeOf(dirname(file))) throw new Stop("--register is inside a git work tree: the register stays outside every repo");
  const entries = readRegister(readFileSync(file, "utf8")), dir = mkdtempSync(join(tmpdir(), "zenith-mail-lists-"));
  try {
    mkdirSync(join(dir, "out"));
    const wrangler = wranglerFor({ copy: "mail", folder: dir }, { ...io, apply: true }, { noBuild: true }); // it only reads until run() below
    const live = d1(wrangler, MAIL_DB, "SELECT address, rule FROM rules ORDER BY address", { mayFail: true });
    if (live.failed) throw new Stop(live.noTable ? `${MAIL_DB} has no table of rules: apply mail/migrations first` : `${MAIL_DB} cannot be read: ${live.failed}`);
    if (args.status) {
      status({ entries, live, counts: d1(wrangler, MAIL_DB, COUNTS), kept: args.subjects ? d1(wrangler, MAIL_DB, KEPT) : null }, io.log, now);
      return 0;
    }
    const plan = planOf({ entries, copies: readCopies(args.folder), live, subs: d1(wrangler, FEED_DB, "SELECT copy_id, source_key, status FROM subscriptions WHERE status != 'removed'") });
    const run = (db, sql) => { if (!sql.length) return; const f = join(dir, "out", "run.sql"); writeFileSync(f, `${sql.join("\n")}\n`); wrangler(["d1", "execute", db, "--remote", "--yes", "--file", f]); };
    if (mail !== undefined) {
      const [what, then] = judgeAgain({ file: args.file !== undefined, mail, entries, at, read: (sql) => d1(wrangler, MAIL_DB, sql), write: (sql) => { if (args.apply) run(MAIL_DB, sql); } });
      io.log(what);
      io.log(args.apply ? `judged again within two minutes: ${then}` : `it would be judged again: ${then}. Nothing was written (--apply)`);
      return 0;
    }
    for (const l of plan.look) io.log(`look: ${l}`);
    for (const { e, key, should, gets, missing } of plan.lists) {
      io.log(`${titleOf(e)}: ${key}, rule ${plan.fresh.includes(e) ? "new" : plan.changed.includes(e) ? "changed" : "as it was"}${e.kind === "company" && !e.check ? ", no check yet: its mails are kept" : ""}`);
      io.log(`  should get it: ${should.join(", ") || "nobody"}; gets it: ${gets.join(", ") || "nobody"}`);
      for (const m of missing) io.log(`  missing: ${m}`);
    }
    for (const { copy, row } of plan.lists.flatMap((l) => l.rows)) io.log(`for sources.json of ${copy}: ${JSON.stringify(row)}`);
    for (const e of plan.fresh) io.log(`leads the address of ${titleOf(e)} to ${WORKER}, once its rule is written: npx ${WRANGLER} email routing rules create ${regDomain(e.address.split("@")[1])} --name "${e.id}" --match-type literal --match-field to --match-value "${e.address}" --action-type worker --action-value ${WORKER}`);
    for (const e of plan.changed) {
      const kept = d1(wrangler, MAIL_DB, `SELECT id, reason, subject FROM mails WHERE rcpt = ${q(e.address)} AND state = 'kept' AND raw IS NOT NULL ORDER BY id DESC LIMIT ${SHOWN + 1}`);
      for (const m of kept.slice(0, SHOWN)) io.log(m.reason === "confirm" ? `stays a sign-up for ${titleOf(e)}: mail ${m.id} (--file if it is a release): ${said(m.subject)}` : `judged again for ${titleOf(e)}: mail ${m.id}, ${m.reason ?? "not judged yet"}: ${said(m.subject)}`);
      if (kept.length > SHOWN) io.log(`more than ${SHOWN} kept mails for ${titleOf(e)}: the older ones are not named here, and are judged again too`);
    }
    const what = `${many(plan.changed.length, "rule")} to write, ${plan.gone.length} to take away`;
    if (!args.apply) { io.log(`${what}. Nothing was written (--apply)`); return 0; }
    run(POOL_DB, plan.changed.flatMap((e) => seedSql(e, at)));
    run(MAIL_DB, ruleSql(plan, at));
    io.log(`${what}: done`);
    return 0;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

await runScript(import.meta.url, main);
