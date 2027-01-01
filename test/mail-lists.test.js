// scripts/copy/mail-lists.mjs: the private register against two made-up copies, the feed's live subscriptions and zenith-mail's rules, behind
// a stand-in for Wrangler; and the whole way of a mail, from the register to the two copies' own databases. Made up, no network.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { main, seedSql } from "../scripts/copy/mail-lists.mjs";
import { buildSources } from "../scripts/copy/gen-sources.mjs";
import { sourceKey } from "../scripts/copy/source-key.mjs";
import { readRule } from "../mail/src/rules.js";
import { FAKE_TOKENS, REPO, START, builtCopy, copyDbs, copyFolder, dropTemp, editJson, loadBuilt, opsIn, tempDir, varsOf } from "./helpers/copies.js";
import { TOKENS, addRow, binding, feedEnv, quiet, subscribe, tap } from "./helpers/feed.js";
import { DAY, MINUTE, arrive, items, mailDb, runTick, wranglerOver } from "./helpers/mail.js";

after(dropTemp);
const iso = (ms) => new Date(ms).toISOString(), NOW = Date.parse("2026-12-20T12:00:00.000Z"), VENDOR = "vendor.example.net";
// a00 covers TST and TSX, a99 covers TST and TSO (test/fixtures/copies). The two others are followed by one copy each, TST by both.
const company = (id, name, over = {}) => ({ id, kind: "company", names: [name], signup_page: `https://${VENDOR}/${id}`, page: `https://${VENDOR}/alerts?c=${id}`, address: `k7${id.toLowerCase()}q@mail.example.com`,
  website: `${id.toLowerCase()}.example.org`, link_hosts: [`${id.toLowerCase()}.example.org`], fallback_url: `https://${id.toLowerCase()}.example.org/news`, check: { domains: [VENDOR], sender: `alerts@${VENDOR}` }, copies: [], ...over });
const A = () => company("TSX", "Samplex Systems", { copies: ["a00"] }), B = () => company("TSO", "Orchard Robotics", { copies: ["a99"] }), BOTH = () => company("TST", "Testco Holdings", { copies: ["a00", "a99"] });
const GRID = (over) => ({ id: "tst-grid", kind: "list", name: "Example Grid", signup_page: "https://grid.example.org/lists", address: "k7grid@mail.example.com", from: ["lists.example.org"], link_hosts: [], fallback_url: "https://grid.example.org/lists",
  copies: ["a00"], routes: [{ match: "outage", page: "https://grid.example.org/lists/outage" }, { page: "https://grid.example.org/lists/all" }], ...over });
const keyOf = (e) => sourceKey({ adapter: "mail", endpoint: e.page, config: {} });

// The three databases behind Wrangler, and the copies' folders. edit: { a00(dir), a99(dir) }.
function world({ entries = [A(), B(), BOTH()], edit = {}, feed = feedEnv() } = {}) {
  const parent = tempDir("zenith-mail-test-"), ops = opsIn(parent), folders = Object.fromEntries(["a00", "a99"].map((c) => [c, copyFolder(c, { parent, edit: edit[c], sources: false })]));
  const register = join(parent, "register.json"), DB = mailDb(), dbs = { "zenith-mail-db": DB, "zenith-feed-db": feed.DB, "news-pool-db": feed.POOL }, writes = [], lines = [], run = wranglerOver(dbs, writes);
  const w = { feed, DB, ops, folders, register, writes, lines, now: NOW,
    put: (list) => writeFileSync(register, JSON.stringify({ entries: list })),
    say: (...argv) => { lines.length = 0; assert.equal(main([`--register=${register}`, `--folder=${ops}`, ...argv], { log: (l) => lines.push(l), run, now: () => w.now }), 0); return lines.join("\n"); },
    rules: () => DB.rows("SELECT address, rule FROM rules ORDER BY address").map((r) => ({ ...r })) };
  w.put(entries);
  return w;
}
const stops = (w, want, ...argv) => { const before = JSON.stringify(w.rules()), n = w.writes.length; assert.throws(() => w.say(...(argv.length ? argv : ["--apply"])), want); assert.deepEqual([JSON.stringify(w.rules()), w.writes.length], [before, n], "nothing was written"); };
const mailRow = (dir, row) => editJson(join(dir, "sources.json"), (s) => { s.rows.push(row); });
const rowOf = (text, copy) => text.split("\n").filter((l) => l.startsWith(`for sources.json of ${copy}: `)).map((l) => JSON.parse(l.slice(l.indexOf("{"))));

test("a dry run says who should get what, prints rows and routing commands, and changes nothing; --apply writes what is new or changed", () => {
  const w = world(), dry = w.say();
  assert.ok(dry.includes(`TSX (Samplex Systems): ${keyOf(A())}, rule new\n  should get it: a00; gets it: nobody\n  missing: a00 has no row for it\n  missing: never_open of a00 lacks tsx.example.org`), dry);
  assert.match(dry, /should get it: a00, a99; gets it: nobody/);
  assert.match(dry, /email routing rules create example\.com --name "TSX" --match-type literal --match-field to --match-value "k7tsxq@mail\.example\.com" --action-type worker --action-value zenith-mail$/m);
  assert.match(dry, /3 rules to write, 0 to take away\. Nothing was written \(--apply\)$/);
  assert.deepEqual([w.writes, w.rules(), rowOf(dry, "a00").map((r) => r.ticker), rowOf(dry, "a99").map((r) => r.ticker)], [[], [], ["TSX", "TST"], ["TSO", "TST"]]);
  assert.deepEqual(rowOf(dry, "a00")[0], { name: "Samplex Systems, Inc.", entity: "samplex", ticker: "TSX", list: "covered", status: "public", lane: "covered_release", adapter: "mail", endpoint: A().page, config: {}, affects: [], role: null, terms: null, closed_site: "tsx.example.org" });
  assert.match(w.say("--apply"), /3 rules to write, 0 to take away: done$/);
  for (const r of w.rules()) assert.ok(readRule(r.address, r.rule).rule, r.rule);
  assert.deepEqual(w.feed.POOL.rows("SELECT key, seeded_at FROM source_seeds ORDER BY key").map((r) => [r.key, r.seeded_at]), [A(), B(), BOTH()].map((e) => [keyOf(e), iso(NOW)]).sort());
  const again = w.say("--apply");
  assert.match(again, /0 rules to write/);
  assert.doesNotMatch(again, /email routing/, "the address is no longer new");
  assert.equal(w.writes.length, 2, "nothing new, nothing written");
  w.put([{ ...A(), names: ["Samplex Systems", "Samplex"] }, B(), BOTH()]);
  assert.match(w.say("--apply"), /TSX \(Samplex Systems\): src_\w+, rule changed[\s\S]*1 rule to write/);
  assert.equal(w.writes.at(-1)[1].match(/INSERT INTO rules/g).length, 1, "only the one that changed");
});

test("kept mails to an address are judged again when its rule is written, and a source's first-poll record is never later than its first mail", async () => {
  const waiting = { ...A(), check: undefined }, w = world({ entries: [waiting] }), key = keyOf(A());
  addRow(w.feed, key, { first_seen: "2026-12-01T00:00:00.000Z" });
  assert.match(w.say("--apply"), /no check yet: its mails are kept/);
  assert.equal(w.feed.POOL.rows("SELECT seeded_at FROM source_seeds")[0].seeded_at, "2026-12-01T00:00:00.000Z");
  const env = { DB: w.DB, POOL: tap(w.feed.POOL) }, mail = release("Samplex Systems Opens a Crane", NOW);
  assert.equal((await arrive(env, mail, { to: A().address, now: NOW })).reason, "no_check");
  w.put([A()]);
  w.now = NOW + DAY;
  w.say("--apply");
  await runTick(env, NOW + DAY);
  assert.deepEqual(w.DB.rows("SELECT state, source_key FROM mails").map((r) => ({ ...r })), [{ state: "filed", source_key: key }]);
  assert.equal(seedSql(GRID(), iso(NOW)).length, 2);
});

test("a sign-up that waits to be confirmed is never filed by writing the check, and a dry run names the mails that are judged again", async () => {
  const w = world({ entries: [{ ...A(), check: undefined }] }), env = { DB: w.DB, POOL: tap(w.feed.POOL) };
  w.say("--apply");
  const ask = "Open the link to confirm your subscription: https://vendor.example.net/c/1";
  const sent = [["Samplex Systems Investor Email Alerts", ask], ["Samplex Systems, Inc. Investor Alerts: Activation Required", ask], ["Samplex Systems - Confirm Email Alert Subscription", ask], ["Samplex Systems Email Alert Sign Up", ask],
    ["Samplex Systems: Thank you for subscribing"], ["Samplex Systems Opens a Crane"]];
  for (const [subject, body] of sent) await arrive(env, release(subject, NOW, body ? { body } : {}), { to: A().address, now: NOW });
  const reasons = () => w.DB.rows("SELECT state, reason FROM mails ORDER BY id").map((r) => r.reason ?? r.state);
  assert.deepEqual(reasons(), [...Array(5).fill("confirm"), "no_check"]);
  w.put([A()]);
  w.now = NOW + MINUTE;
  // Kept mails of another address, however many, hide none of this one's.
  w.DB.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600) INSERT INTO mails (received_at, rcpt, envelope_from, state, reason, raw) SELECT '2026-12-20T12:00:00.000Z', 'other@mail.example.com', '', 'kept', 'no_route', 'x' FROM n");
  const dry = w.say();
  w.DB.exec("DELETE FROM mails WHERE rcpt = 'other@mail.example.com'");
  assert.equal(dry.match(/^stays a sign-up for TSX \(Samplex Systems\): mail \d \(--file if it is a release\): /gm).length, 5);
  assert.deepEqual(dry.split("\n").filter((l) => l.startsWith("judged again")), ["judged again for TSX (Samplex Systems): mail 6, no_check: Samplex Systems Opens a Crane"]);
  w.say("--apply");
  await runTick(env, NOW + DAY);
  assert.deepEqual([reasons(), items(env).map((i) => i.title)], [[...Array(5).fill("confirm"), "filed"], ["Samplex Systems Opens a Crane"]]);
  assert.doesNotMatch(w.say(), /judged again/, "nothing changed");
});

test("it stops, and writes nothing, on every mistake that could lead a mail to a wrong copy", () => {
  const w = world(), of = (...entries) => { w.put(entries); return w; };
  stops(of(A(), { ...B(), address: A().address }), /share one address/);
  stops(of(A(), { ...B(), page: A().page }), /share one page: each source/);
  stops(of({ ...A(), page: `https://${VENDOR}/alerts#a` }, { ...B(), page: `https://${VENDOR}/alerts#b` }), /share one page \(two spellings of it, or only what stands behind #/);
  stops(of({ ...A(), page: `https://${VENDOR}/a` }, { ...B(), page: `https://${VENDOR}/a/` }), /share one page \(/);
  stops(of(A(), { ...A(), address: "k7new@mail.example.com", page: `https://${VENDOR}/other` }), /TSX \(Samplex Systems\) is there twice/);
  stops(of(GRID(), { ...A(), page: "https://grid.example.org/lists/all" }), /share one page/);
  // One page in two spellings; two routes of one list with one page.
  for (const [a, b] of [["/alerts/%41", "/alerts/A"], ["/a?x=1&y=2", "/a?y=2&x=1"], ["/a?", "/a"], ["/a/?c=1", "/a?c=1"]]) stops(of({ ...A(), page: `https://${VENDOR}${a}` }, { ...B(), page: `https://${VENDOR}${b}` }), /share one page \(/);
  const routes = (a, b, to = ["a99"]) => GRID({ routes: [{ match: "north", page: `https://grid.example.org/lists${a}`, copies: ["a00"] }, { match: "south", page: `https://grid.example.org/lists${b}`, copies: to }] });
  for (const [a, b] of [["#north", "#south"], ["", ""], ["", "/"]]) stops(of(routes(a, b)), /tst-grid \(Example Grid\) has two routes with one page/);
  stops(of(routes("#north", "#south", ["a00"])), /two routes with one page/);
  w.put([routes("", "", ["a00"])]);
  assert.match(w.say(), /1 rule to write/, "one page, one text, the same copies");
  stops(of({ ...A(), copies: ["a00", "a99"] }), /TSX \(Samplex Systems\) is for a99, which does not cover it/);
  stops(of({ ...A(), copies: ["a55"] }), /for a55, and there is no such copy/);
  stops(of({ ...A(), names: ["Alpha Widgets"] }), /a00 covers TSX under the name "Samplex Systems, Inc\."/);
  // Whose sender it is.
  for (const own_domain of ["gmail.com", "sendgrid.net", "q4inc.com", VENDOR, "sx.example.org"]) stops(of({ ...A(), check: { own_domain } }), /TSX \(Samplex Systems\): own_domain .* is not its website tsx\.example\.org/);
  for (const check of [{ own_domain: "news.tsx.example.org" }, { own_domain: "samplex.example.com", sender: "ir@samplex.example.com" }]) { w.put([{ ...A(), check }]); assert.match(w.say(), /1 rule to write/); }
  stops(of({ ...A(), check: { domains: [VENDOR], sender: "ir@tsx.example.org" } }), /its sender is at none of the domains of its check/);
  // What two senders have in common.
  stops(of({ ...A(), check: { own_domain: VENDOR } }, B()), /one sending domain, and it is the own_domain of one/);
  stops(of({ ...A(), check: { own_domain: "prnewswire.com" } }), /nobody's own_domain/);
  stops(of(A(), { ...B(), subject_without_name: true }), /has subject_without_name, and TSX .* may have the same sender/);
  const list = (e, id) => ({ ...e, check: { domains: [VENDOR], list_id: id } });
  stops(of(list(A(), "one.example.net"), list(B(), "one.example.net")), /have one list_id/);
  stops(of({ ...A(), names: ["Samplex Systems", "Orchard"] }, B()), /"Orchard Robotics" of TSO .* begins with "Orchard" of TSX/);
  w.put([{ ...list(A(), "a.example.net"), names: ["Samplex Systems", "Orchard"] }, list(B(), "b.example.net")]);
  assert.match(w.say(), /2 rules to write/, "their own List-Ids tell them apart");
  assert.deepEqual(w.writes, []);
});

test("a name that another company's begins with stops the script, whether that company has an entry, a check or neither; a short one is pointed out", () => {
  const other = (list, over = {}) => ({ a99: (dir) => mailRow(dir, { name: "Samplex Tools, Inc.", entity: "samplex_tools", ticker: list === "covered" ? "TSQ" : null, list, status: "public", lane: `${list === "covered" ? "covered" : "aux"}_release`, adapter: "rss", endpoint: "https://example.com/sq.xml", config: {}, affects: [], role: null, terms: null, ...over }) });
  const short = { ...A(), names: ["Samplex"] }, two = { ...A(), names: ["Samplex Systems", "Orchard Robotics"] };
  for (const list of ["covered", "aux"]) {
    const w = world({ entries: [short], edit: other(list) });
    stops(w, /"Samplex Tools, Inc\." \(a99\) begins with "Samplex" of TSX \(Samplex\)/);
    w.put([{ ...short, check: undefined }]);
    assert.match(w.say(), /look: "Samplex Tools, Inc\." \(a99\) begins with "Samplex"/, "nothing is filed yet, so it is only said");
    for (const over of [{ check: { domains: [VENDOR], list_id: "tsx.example.net" } }, { check: { own_domain: "tsx.example.org" } }, { subject_without_name: true }]) { w.put([{ ...short, ...over }]); assert.match(w.say(), /1 rule to write/); }
    w.put([A()]);
    assert.doesNotMatch(w.say(), /look:/);
  }
  const w = world({ entries: [two] });
  stops(w, /"Orchard Robotics Corp\." \(a99\) begins with "Orchard Robotics" of TSX/);
  w.put([two, { ...B(), check: undefined }]);
  stops(w, /begins with "Orchard Robotics" of TSX/);
  w.put([{ ...A(), names: ["Samplex Systems", "Orc"] }, { ...B(), check: undefined, names: ["Orchard Robotics", "Orc Machines"] }]);
  stops(w, /"Orc Machines" of TSO \(Orchard Robotics\) begins with "Orc" of TSX/);
  w.put([two, { ...B(), check: { domains: [VENDOR], sender: `orchard@${VENDOR}` } }]);
  assert.match(w.say(), /2 rules to write/, "its exact sender is another one");
  w.put([short]);
  assert.match(w.say(), /look: "Samplex" is shorter than the name it is covered under, "Samplex Systems, Inc\.": every company whose name begins so passes/);
});

test("a namesake with another ticker is another company, unless its whole name is the same: then it is pointed out", () => {
  const namesake = (name, over = {}) => ({ a99: (dir) => mailRow(dir, { name, entity: "samplex_two", ticker: "SSH", list: "covered", status: "public", lane: "covered_release", adapter: "rss", endpoint: "https://example.com/sh.xml", config: {}, affects: [], role: null, terms: null, ...over }) });
  for (const name of ["Samplex Systems Holdings Ltd.", "Samplex Systems Corp."]) stops(world({ entries: [A()], edit: namesake(name) }), /"Samplex Systems (?:Holdings Ltd|Corp)\." \(a99\) begins with "Samplex Systems" of TSX .*spell its name alike/);
  const same = world({ entries: [A()], edit: namesake("Samplex Systems Inc") }).say();
  assert.match(same, /look: "Samplex Systems Inc" \(a99\) has the ticker SSH[\s\S]*1 rule to write/);
  for (const over of [{ ticker: null, list: "aux", lane: "aux_release" }, { ticker: "TSX" }]) assert.doesNotMatch(world({ entries: [A()], edit: namesake("Samplex Systems Holdings Ltd.", over) }).say(), /look:/);
});

test("names and a prefix that keep a company's own releases, or let another's pass, are pointed out", () => {
  const w = world(), said = (over) => { w.put([{ ...A(), ...over }]); return w.say().split("\n").filter((l) => l.startsWith("look:")).join("\n"); };
  assert.equal(said({ names: ["Samplex Systems, Inc."] }), 'look: TSX (Samplex Systems, Inc.): a subject that leaves out or writes otherwise what ends "Samplex Systems, Inc." is kept: add "Samplex Systems" to names');
  for (const over of [{ names: ["Samplex Systems, Inc.", "Samplex Systems"] }, { names: ["Samplex Systems", "CORRECTING and REPLACING Samplex Systems"] }, { names: ["Samplex Systems, Inc."], check: { domains: [VENDOR], list_id: "tsx.example.net" }, subject_without_name: true }, { prefix: "Press Release:" }]) assert.equal(said(over), "");
  assert.match(said({ names: ["Samplex Systems", "Zeta Mills"] }), /^look: "Zeta Mills" of TSX \(Samplex Systems\) is not the name it is covered under, "Samplex Systems, Inc\."[^\n]*$/);
  assert.match(said({ subject_without_name: true }), /^look: every mail from alerts@vendor\.example\.net to the address of TSX \(Samplex Systems\) is filed, whatever company it names[^\n]*$/);
  assert.match(said({ prefix: "Orchard Robotics:" }), /^look: the prefix of TSX \(Samplex Systems\) begins with another company's name, "Orchard Robotics Corp\."$/);
});

test("an address is one list's for good: retired it stays in the register, and its rule goes away", () => {
  const w = world();
  w.say("--apply");
  w.put([B(), BOTH()]);
  stops(w, /has a rule of TSX for an address that the register does not have/);
  w.put([{ ...B(), address: A().address }, BOTH()]);
  stops(w, /the address of TSO \(Orchard Robotics\) was TSX's: a new list needs a new address/);
  const over = { ...A(), copies: [], retired: "2026-12-19" };
  w.put([over, B(), BOTH()]);
  assert.match(w.say("--apply"), /0 rules to write, 1 to take away: done/);
  assert.equal(w.rules().length, 2);
  w.put([over, { ...B(), address: A().address }, BOTH()]);
  stops(w, /share one address/);
  w.put([over, { ...A(), address: "k7new@mail.example.com" }, B(), BOTH()]);
  assert.match(w.say(), /TSX \(Samplex Systems\): src_\w+, rule new/, "the same company at a new address keeps its source");
  w.put([{ ...over, id: "TSY" }, A(), B(), BOTH()]);
  stops(w, /share one/);
});

test("a copy that has a mail source the register does not give it stops everything, in its list and live", () => {
  const w = world(), [row] = rowOf(w.say(), "a00");
  mailRow(w.folders.a99, { ...row });
  stops(w, /a99 has a mail row for TSX \(Samplex Systems\), and the register does not give it to a99/);
  editJson(join(w.folders.a99, "sources.json"), (s) => { s.rows.pop(); });
  subscribe(w.feed, "a99", keyOf(A()));
  stops(w, /a99 gets TSX \(Samplex Systems\) live, and the register does not give it to a99/);
  w.feed.DB.exec("UPDATE subscriptions SET status = 'removed'");
  mailRow(w.folders.a00, { ...row, endpoint: `${row.endpoint}&x=1` });
  stops(w, /no entry has that page, spelled the same/);
  editJson(join(w.folders.a00, "sources.json"), (s) => { s.rows.splice(-1, 1, { ...row, ticker: "TST", entity: "testco" }); });
  stops(w, /a00 has the mail row of TSX \(Samplex Systems\) under another company or list/);
  editJson(join(w.folders.a00, "sources.json"), (s) => { s.rows.splice(-1, 1, row); });
  subscribe(w.feed, "a00", keyOf(A()), { status: "paused" });
  assert.match(w.say(), /missing: a00 has paused it/);
  w.feed.DB.exec("UPDATE subscriptions SET status = 'active' WHERE copy_id = 'a00'");
  assert.match(w.say(), /should get it: a00; gets it: a00\n  missing: never_open of a00 lacks tsx\.example\.org\n/);
  // Nobody's key in the register, but in a rule that is live.
  w.DB.db.prepare("INSERT INTO rules VALUES ('k7tsxq@mail.example.com', ?, 'x')").run(JSON.stringify({ id: "TSX", source_key: "src_gone00000001" }));
  subscribe(w.feed, "a99", "src_gone00000001");
  stops(w, /a99 gets src_gone00000001 live/);
});

test("a list with several routes: a source each, and a route may have copies of its own", () => {
  const w = world({ entries: [GRID()] }), dry = w.say();
  assert.equal(dry.match(/tst-grid \(Example Grid\): src_/g).length, 2);
  w.put([GRID({ routes: [{ ...GRID().routes[0], copies: ["a99"] }, GRID().routes[1]] })]);
  assert.match(w.say("--apply"), /should get it: a99[\s\S]*should get it: a00/);
  const { rule } = readRule(GRID().address, w.rules()[0].rule);
  assert.deepEqual([rule.kind, rule.routes.length, rule.routes[1].subject], ["list", 2, null]);
});

test("the register is read strictly and only outside a repo; the script says no path", () => {
  const w = world(), bad = [[{ kind: "x" }, /kind must be/], [{ adress: "x" }, /a field nobody reads: adress/], [{ id: "tsx" }, /its ticker or its SEC number/], [{ copies: "a00" }, /copies must be a list/], [{ copies: ["a00", "a00"] }, /copies must be a list/],
    [{ page: "http://example.com" }, /page: the endpoint must be an https address/], [{ website: "https://a.example.org" }, /website must be a plain host/], [{ website: "co.uk" }, /website must be/], [{ names: undefined }, /makes no rule: names/], [{ address: "A@mail.example.com" }, /makes no rule: address/],
    [{ check: { domains: [VENDOR] } }, /makes no rule: check needs sender or list_id/], [{ retired: "2026-12-01" }, /is retired, so copies must be empty/], [{ headline_only: false }, /headline_only/], [{ signup_page: "form" }, /signup_page/]];
  for (const [over, want] of bad) { w.put([{ ...A(), ...over }]); stops(w, want); }
  for (const text of ["{", "[]", '{"entries":{}}']) { writeFileSync(w.register, text); stops(w, /the register/); }
  w.put([A()]);
  const io = { log: () => {}, run: () => assert.fail("nothing may run") };
  assert.throws(() => main([`--register=${join(REPO, "package.json")}`, `--folder=${w.ops}`], io), /inside a git work tree/);
  for (const [argv, want] of [[[`--folder=${w.ops}`], /--register=<file> is required/], [[`--register=${w.register}`], /--folder=<dir> is required/], [[`--register=${w.register}`, `--folder=${w.ops}`, "--subjects"], /goes with --status/],
    [[`--register=${w.register}`, `--folder=${w.ops}`, "--status", "--apply"], /only reads/], [[`--register=${w.register}x`, `--folder=${w.ops}`], /names no file/]]) assert.throws(() => main(argv, io), want);
  assert.ok(!w.say().includes(basename(w.ops)));
  w.DB.exec("DROP TABLE rules");
  assert.throws(() => w.say(), /has no table of rules: apply mail\/migrations first/);
  assert.match(execFileSync(process.execPath, ["-e", "import('./scripts/copy/mail-lists.mjs').then(() => console.log('loads'))"], { cwd: REPO, encoding: "utf8" }), /loads/);
});

// A company's release as its vendor sends it.
const release = (Subject, at, { body = `${Subject}. The port of TST has a new crane.`, from = `alerts@${VENDOR}` } = {}) => ({ auth: `mx.cloudflare.net; dkim=pass header.d=${VENDOR} header.s=s1 header.b=abc123; dmarc=pass header.from=${VENDOR} policy.dmarc=none; spf=pass smtp.mailfrom=b@${VENDOR}`,
  head: { From: `News <${from}>`, Subject, "List-Id": null, Date: new Date(at).toUTCString() }, body });

test("--status: counts, reasons, names and ages; subjects only when asked; void rules and strangers named without an address", async () => {
  const w = world(), env = { DB: w.DB, POOL: tap(w.feed.POOL) };
  w.say("--apply");
  await arrive(env, release("Samplex Systems Opens a Crane", NOW), { to: A().address, now: NOW - 3 * 60 * MINUTE });
  await arrive(env, release("Hidden Subject", NOW), { to: A().address, now: NOW - 2 * DAY });
  await arrive(env, release("Please confirm your subscription", NOW), { to: B().address, now: NOW - 30 * MINUTE });
  await arrive(env, release("Hello", NOW), { to: "stranger@mail.example.com", now: NOW });
  w.DB.exec(`UPDATE rules SET rule = '{"id":"TST"}' WHERE address = '${BOTH().address}'`);
  const n = w.writes.length, text = w.say("--status");
  assert.equal(text, ["TSX (Samplex Systems): 1 filed, the last 3 h ago", "  kept, company_name: 1, 2 days old", "TSO (Orchard Robotics): nothing filed yet", "  sign-up to confirm: 1, 30 min old",
    "VOID: the rule of TST (Testco Holdings): kind", "TST (Testco Holdings): nothing filed yet", "to no address of the register: nothing filed yet", "  kept, no_rule: 1, 0 min old"].join("\n"));
  assert.match(w.say("--status", "--subjects"), /mail 2, 2 days old, company_name: Hidden Subject\n      from News <alerts@vendor\.example\.net>; list none; spf=pass dkim=pass/);
  assert.equal(w.writes.length, n);
});

test("--file lets one kept mail pass, and never one whose sender does not fit; --again has one judged again by its rule", async () => {
  const w = world(), env = { DB: w.DB, POOL: tap(w.feed.POOL) }, state = () => w.DB.rows("SELECT state, reason FROM mails ORDER BY id").map((r) => r.reason ?? r.state);
  w.say("--apply");
  const send = (Subject, over) => arrive(env, release(Subject, NOW, over), { to: A().address, now: NOW - 3 * MINUTE });
  for (const s of ["Samplex Systems to Publish Weekly News", "Confirm Your Account, Samplex Systems Tells Port", "Crane Opens at Samplex Systems"]) await send(s);
  await send("Samplex Systems Opens a Crane", { from: `other@${VENDOR}` });
  await send("Samplex Systems Shuts a Crane");
  assert.deepEqual(state(), ["digest", "confirm", "company_name", "company_sender", "filed"]);
  const n = w.writes.length;
  assert.match(w.say("--file=1"), /^mail 1 to TSX \(Samplex Systems\), kept, digest: Samplex Systems to Publish Weekly News\nit would be judged again: filed if its sender or List-Id fits\. Nothing was written \(--apply\)$/);
  assert.equal(w.writes.length, n);
  for (const id of [1, 2, 3]) assert.match(w.say(`--file=${id}`, "--apply"), /judged again within two minutes/);
  for (const [argv, want] of [[["--file=4"], /mail 4 is kept for company_sender, which --file does not pass over/], [["--file=5"], /mail 5 is not kept/], [["--file=99"], /no such mail/], [["--file=x"], /number of one mail/], [["--file=1", "--again=1"], /one of the two/], [["--file=1", "--status"], /--status only reads/]]) stops(w, want, ...argv, "--apply");
  await runTick(env, NOW + MINUTE);
  assert.deepEqual([state(), items(env).length], [["filed", "filed", "filed", "company_sender", "filed"], 4]);
  // Judged again for another cause, it still passes its name and not its sender.
  w.put([{ ...A(), check: { domains: [VENDOR], sender: `other@${VENDOR}` } }, B(), BOTH()]);
  w.say("--apply");
  const [{ pool_url: url }] = w.DB.rows("SELECT pool_url FROM mails WHERE id = 5");
  assert.match(w.say(`--again=${url}`, "--apply"), /^mail 5 to TSX \(Samplex Systems\), filed: Samplex Systems Shuts a Crane\n/);
  w.say("--again=1", "--apply");
  await runTick(env, NOW + MINUTE);
  assert.deepEqual(state(), ["company_sender", "filed", "filed", "filed", "company_sender"]);
  w.put([A(), B(), BOTH()]);
  w.say("--apply");
  await runTick(env, NOW + MINUTE);
  assert.deepEqual(state(), ["digest", "filed", "filed", "filed", "known"], "--again takes back what --file allowed");
  w.DB.exec(`UPDATE mails SET pool_url = '${url}' WHERE id IN (2, 5)`);
  stops(w, /2 mails have that address, so give a number: 2 to TSX \(Samplex Systems\), filed; 5 to TSX \(Samplex Systems\), known/, `--again=${url}`, "--apply");
  w.DB.exec("UPDATE mails SET raw = NULL");
  stops(w, /its text is gone/, "--again=1", "--apply");
});

test("closed_site: the build stops while never_open lacks the company's website", () => {
  const rows = JSON.parse(readFileSync(join(REPO, "test", "fixtures", "copies", "a00", "sources.json"), "utf8")).rows, [row] = rowOf(world().say(), "a00");
  const build = (r, neverOpen) => buildSources({ copy: "a00", rows: [...rows, r], start: START, neverOpen });
  for (const list of [undefined, [], ["other.example.org"], ["x.tsx.example.org"]]) assert.throws(() => build(row, list), /needs tsx\.example\.org closed: put it on never_open/);
  for (const list of [["tsx.example.org"], ["example.org"]]) assert.equal(build(row, list).catalog["covered.json"].sources[sourceKey(row)], "TSX");
  assert.deepEqual([build(row, ["example.org"]).noOpen.sources, build({ ...row, headline_only: true }, ["example.org"]).noOpen.sources], [[], [sourceKey(row)]]);
  assert.throws(() => build({ ...row, closed_site: undefined }, []), /needs headline_only: true or closed_site/);
  assert.throws(() => build({ ...row, closed_site: "https://tsx.example.org" }, []), /closed_site must be a plain host/);
});

test("end to end, two copies: each company's mail reaches the copies that follow it within its next look, and never another", async () => {
  const parent = tempDir("zenith-mail-e2e-"), first = world().say(), copies = {}, feed = feedEnv(), now = Date.now();
  for (const copy of ["a00", "a99"]) {
    const b = await builtCopy(copy, { parent, edit: (dir) => { editJson(join(dir, "copy.json"), (c) => { c.never_open = ["example.org"]; }); for (const r of rowOf(first, copy)) mailRow(dir, r); } });
    for (const s of JSON.parse(readFileSync(join(b.folder, "out", "subscriptions.json"), "utf8"))) subscribe(feed, copy, s.source_key, { lane: s.lane, start_at: iso(now - 14 * DAY), subscribed_at: iso(now - DAY) });
    copies[copy] = { ...(await loadBuilt(b.dir)), dbs: copyDbs(copy), dir: b.dir };
  }
  // The register goes in through the script, against these very folders.
  const w = world({ feed });
  w.now = now - MINUTE;
  for (const copy of ["a00", "a99"]) for (const r of rowOf(first, copy)) { mailRow(w.folders[copy], r); editJson(join(w.folders[copy], "copy.json"), (c) => { c.never_open = ["example.org"]; }); }
  assert.doesNotMatch(w.say("--apply"), /missing/);
  const env = { DB: w.DB, POOL: tap(feed.POOL) }, send = async (Subject, to, over) => { const r = await arrive(env, release(Subject, now, over), { to: to.address, now }); return r.reason ?? r.state; };
  assert.deepEqual([await send("Samplex Systems Opens a Crane", A()), await send("Orchard Robotics Opens a Barn", B()), await send("Testco Holdings Opens a Port", BOTH())], ["filed", "filed", "filed"]);
  const wrong = [await send("Orchard Robotics Shuts a Barn", A()), await send("Orchard Robotics Signs a Deal With Samplex Systems", A()), await send("Orchard Robotics Signs a Deal", A(), { body: "Samplex Systems and Orchard Robotics signed." }),
    await send("Samplex Tools Opens a Mill", A()), await send("Your alerts: Samplex Systems, Orchard Robotics", A()), await send("Samplex Systems Shuts a Crane", B())];
  assert.deepEqual([wrong, items(env).length], [Array(6).fill("company_name"), 3]);
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("", { status: 404 });
  try {
    await quiet(async () => {
      for (const [copy, { worker, dbs, dir }] of Object.entries(copies)) {
        const waits = [], vars = varsOf(dir), e = { ...vars, ...FAKE_TOKENS, ...dbs, FEED: binding(feed, copy), FEED_TOKEN: TOKENS[copy] };
        await worker.scheduled({ cron: "* * * * *", scheduledTime: Math.floor(now / (5 * MINUTE)) * 5 * MINUTE + Number(vars.TICK_OFFSET_MIN) * MINUTE }, e, { waitUntil: (p) => waits.push(p), passThroughOnException() {} });
        while (waits.length) await waits.shift();
      }
    });
  } finally { globalThis.fetch = real; }
  const got = (copy) => copies[copy].dbs.DB.rows("SELECT ticker, title FROM items ORDER BY ticker").map((r) => [r.ticker, r.title]);
  assert.deepEqual(got("a00"), [["TST", "Testco Holdings Opens a Port"], ["TSX", "Samplex Systems Opens a Crane"]]);
  assert.deepEqual(got("a99"), [["TSO", "Orchard Robotics Opens a Barn"], ["TST", "Testco Holdings Opens a Port"]]);
  for (const [copy, other] of [["a00", "Orchard"], ["a99", "Samplex"]]) for (const db of Object.values(copies[copy].dbs)) for (const { name } of db.rows("SELECT name FROM sqlite_master WHERE type = 'table'")) assert.ok(!JSON.stringify(db.rows(`SELECT * FROM "${name}"`)).includes(`${other} `), `${copy} ${name}`);
  assert.ok(existsSync(w.register));
});
