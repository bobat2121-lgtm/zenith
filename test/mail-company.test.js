// A company's own address (mail/src/company.js, rules.js, take.js): only its own releases are filed, and everything in doubt is kept
// with a reason. Made-up companies, vendors and mails only.
import test from "node:test";
import assert from "node:assert/strict";
import { beginsWith } from "../mail/src/company.js";
import { readRule } from "../mail/src/rules.js";
import { DAY, NOW, arrive, items, mailEnv, runTick, setRule } from "./helpers/mail.js";

const VENDOR = "vendor.example.net", ALPHA = "tst-alpha@mail.example.com", BRAVO = "tst-bravo@mail.example.com", KEYS = { [ALPHA]: "src_mailalpha001", [BRAVO]: "src_mailbravo001" };
const rule = (to, names, check, over = {}) => ({ id: "TST", kind: "company", source_key: KEYS[to], names, check, link_hosts: ["www.example.org"], fallback_url: "https://www.example.org/news", ...over });
const OWN = { own_domain: "alpha.example.com" }, SHARED = { domains: [VENDOR], sender: `alerts@${VENDOR}` };
const proof = (domain) => `mx.cloudflare.net; dkim=pass header.d=${domain} header.s=s1 header.b=abc123; dmarc=pass header.from=${domain} policy.dmarc=none; spf=pass smtp.mailfrom=bounce@${domain}`;
// A mail of a company alert. from: the address in From; its domain has sent it.
const mail = (Subject, { from = `alerts@${VENDOR}`, by = from.split("@")[1], list = null, body = "The new crane is open.", ...more } = {}) =>
  ({ auth: proof(by), head: { From: `News <${from}>`, Subject, "List-Id": list && `Alerts <${list}>` }, body, ...more });
const env = (check = SHARED, over = {}) => {
  const e = mailEnv({ rule: null });
  setRule(e, null);
  e.DB.db.prepare("INSERT INTO rules VALUES (?, ?, 'x'), (?, ?, 'x')").run(ALPHA, JSON.stringify(rule(ALPHA, ["Alpha Widgets"], check, over)), BRAVO, JSON.stringify(rule(BRAVO, ["Bravo Tools"], SHARED)));
  return e;
};
const at = async (e, m, to = ALPHA) => { const r = await arrive(e, m, { to }); return r.reason ?? r.source_key; };

test("a name counts whole and at the start only", () => {
  for (const s of ["Alpha Widgets", "ALPHA  WIDGETS reports", "Alpha Widgets, Inc. Reports", "Alpha Widgets® Reports", "Alpha Widgets’s crane", "Alpha Widgets' crane", "Alpha Widgets: news", "Alpha Widgets - news", "Alpha\u00a0Widgets (TST) news"]) assert.ok(beginsWith(s, "Alpha Widgets"), s);
  for (const s of ["", "Alpha", "Alpha Widgetsmith Reports", "Alpha Widgets-Omega Reports", "Alpha Widgets.com Reports", "Alpha Widgets&Sons", "Alpha Widgets2", "Alpha Tools Reports", "The Alpha Widgets", "Bravo signs with Alpha Widgets"]) assert.ok(!beginsWith(s, "Alpha Widgets"), s);
});

test("the company's own domain sends it: filed under its name only", async () => {
  const e = env(OWN), own = { from: "ir@news.alpha.example.com", by: "alpha.example.com" };
  const row = await arrive(e, mail("Alpha Widgets Reports Third Quarter Results", own), { to: ALPHA });
  assert.deepEqual([row.state, row.source_key, items(e)[0].title], ["filed", KEYS[ALPHA], "Alpha Widgets Reports Third Quarter Results"]);
  assert.equal(await at(e, mail("Bravo Tools Reports Third Quarter Results", own)), "company_name");
  assert.equal(await at(e, mail("Alpha Widgets Reports Record Sales")), "other_sender", "a vendor is not its domain");
});

test("two companies at one vendor, one sender: each address files its own company, and B's mail at A's address is kept", async () => {
  const e = env();
  assert.equal(await at(e, mail("Alpha Widgets Opens a Crane")), KEYS[ALPHA]);
  assert.equal(await at(e, mail("Bravo Tools Opens a Crane"), BRAVO), KEYS[BRAVO]);
  assert.equal(await at(e, mail("Bravo Tools Opens a Crane")), "company_name", "A's address typed into B's form");
  assert.equal(await at(e, mail("Bravo Tools Signs Supply Deal With Alpha Widgets")), "company_name", "A named inside the subject");
  assert.equal(await at(e, mail("Bravo Tools Signs a Deal", { body: "Alpha Widgets and Bravo Tools signed today. Alpha Widgets buys." })), "company_name", "A named at the start of the text");
  assert.equal(await at(e, mail("Alpha Tools Opens a Crane")), "company_name", "the first word is the same");
  assert.equal(await at(e, mail("Third Quarter Results", { body: "Alpha Widgets reports its results." })), "company_name");
  assert.deepEqual(items(e).map((i) => i.source_key), [KEYS[ALPHA], KEYS[BRAVO]]);
});

test("the exact sender, and the exact List-Id, count where the rule names them", async () => {
  const sender = env({ domains: [VENDOR], sender: `alpha@${VENDOR}` }), subject = "Alpha Widgets Opens a Crane";
  assert.equal(await at(sender, mail(subject, { from: `alpha@${VENDOR}` })), KEYS[ALPHA]);
  for (const from of [`bravo@${VENDOR}`, `alpha@sub.${VENDOR}`]) assert.equal(await at(sender, mail(subject, { from, by: VENDOR })), "company_sender", from);
  assert.equal(await at(sender, mail(subject, { from: `alpha@${VENDOR}`, by: "other.example.org" })), "other_sender");
  const list = env({ domains: [VENDOR], list_id: `alpha.${VENDOR}` });
  assert.equal(await at(list, mail(subject, { list: `alpha.${VENDOR}` })), KEYS[ALPHA]);
  for (const id of [`alphabet.${VENDOR}`, `x.alpha.${VENDOR}`, `bravo.${VENDOR}`, null]) assert.equal(await at(list, mail(subject, { list: id })), "company_list", String(id));
});

test("subjects that never name the company: filed by its exact List-Id or sender, and no rule can go without one", async () => {
  const e = env({ domains: [VENDOR], list_id: `alpha.${VENDOR}` }, { subject_without_name: true });
  assert.equal(await at(e, mail("Third Quarter Results", { list: `alpha.${VENDOR}` })), KEYS[ALPHA]);
  assert.equal(await at(e, mail("Third Quarter Results", { list: `bravo.${VENDOR}` })), "company_list");
  assert.deepEqual(readRule(ALPHA, JSON.stringify(rule(ALPHA, ["Alpha Widgets"], OWN, { subject_without_name: true }))), { problem: "check needs sender or list_id" });
});

test("a fixed prefix is passed over and leaves the title; no other word is", async () => {
  const e = env(SHARED, { prefix: "Press Release:" });
  const row = await arrive(e, mail("PRESS  RELEASE: Alpha Widgets Opens a Crane"), { to: ALPHA });
  assert.deepEqual([row.state, row.title], ["filed", "Alpha Widgets Opens a Crane"]);
  assert.equal(await at(e, mail("Alpha Widgets Shuts a Crane")), KEYS[ALPHA]);
  assert.equal(await at(e, mail("Press Release: Bravo Tools on Alpha Widgets")), "company_name");
  assert.equal(await at(e, mail("Event: Alpha Widgets Opens a Crane")), "company_name");
});

test("a digest for several companies is kept, and one release in two versions is not one", async () => {
  const e = env(), wire = (city, name) => `${city}--(BUSINESS WIRE)--${name}, a maker of made-up things in the port of TST, today said that its crane is open.`;
  assert.equal(await at(e, mail("Your alerts: Alpha Widgets, Bravo Tools")), "company_name");
  for (const s of ["Alpha Widgets, Bravo Tools: 2 new press releases", "Alpha Widgets daily news summary", "Alpha Widgets Digest"]) assert.equal(await at(e, mail(s)), "digest", s);
  assert.equal(await at(e, mail("Alpha Widgets Opens a Crane", { body: `${wire("PORT A", "Alpha Widgets")}\n\n${wire("PORT B", "Bravo Tools")}` })), "digest");
  const both = `--b\nContent-Type: text/plain\n\n${wire("PORT A", "Alpha Widgets")} Plain only.\n--b\nContent-Type: text/html\n\n<p>${wire("PORT A", "<b>Alpha Widgets</b>")}</p>\n--b--\n`;
  assert.equal(await at(e, mail("Alpha Widgets Opens a Crane", { type: "multipart/alternative; boundary=b", body: both })), KEYS[ALPHA]);
  assert.equal(await at(e, mail("Alpha Widgets Gives Monthly Update on 3 New Cranes")), KEYS[ALPHA]);
});

test("a request to confirm the sign-up is known before the company is checked, from whatever proved sender, and keeps its text", async () => {
  const e = env(OWN), link = "https://vendor.example.net/confirm/1";
  for (const [subject, body] of [["Please confirm your email alert subscription", "Thank you."], ["Validate Account", "Thank you."], ["Email Alert Subscription Confirmation", "Thank you."],
    ["Alpha Widgets: confirm your subscription", "Thank you."], ["Welcome to Alpha Widgets alerts", `To activate your email alerts, open ${link}`]]) {
    const row = await arrive(e, mail(subject, { body: `${body} ${link}` }), { to: ALPHA });
    assert.deepEqual([row.state, row.reason, row.next_at, row.cut, row.body.includes(link)], ["kept", "confirm", null, 0, true], subject);
  }
  assert.equal(await at(e, { ...mail("Please confirm your subscription"), auth: null }), "no_verdict");
  const own = (subject, body) => mail(subject, { from: "ir@alpha.example.com", body });
  assert.equal(await at(e, own("Alpha Widgets Confirms Outlook", "The outlook is confirmed.")), KEYS[ALPHA]);
  assert.equal(await at(e, own("Alpha Widgets Launches Account Verification Service", "Read more. Verify your e-mail settings here.")), KEYS[ALPHA]);
  assert.equal(await at(e, own("Alpha Widgets Annual Meeting", `${"The meeting is open to all. ".repeat(100)}Please confirm your e-mail address at the door.`)), KEYS[ALPHA]);
  await runTick(e, NOW + 29 * DAY);
  assert.equal(e.DB.rows("SELECT 1 FROM mails WHERE reason = 'confirm' AND body IS NOT NULL").length, 5);
});

test("before the sender is known every mail is kept whole, and is judged once the check is written", async () => {
  const e = env(SHARED, { check: undefined }), big = `The crane is open. ${"x ".repeat(60_000)}`;
  const row = await arrive(e, mail("Alpha Widgets Opens a Crane", { body: big }), { to: ALPHA });
  assert.deepEqual([row.state, row.reason, row.cut, row.next_at], ["kept", "no_check", 0, null]);
  assert.equal(await at(e, mail("Validate Account")), "confirm");
  assert.deepEqual(items(e), []);
  setRule(e, JSON.stringify(rule(ALPHA, ["Alpha Widgets"], SHARED)), ALPHA);
  e.DB.exec("UPDATE mails SET next_at = received_at WHERE state = 'kept'");
  await runTick(e, NOW + DAY);
  assert.deepEqual(e.DB.rows("SELECT state, reason FROM mails").map((r) => ({ ...r })), [{ state: "filed", reason: null }, { state: "kept", reason: "confirm" }]);
});

test("a company's rule is read strictly", () => {
  const read = (over) => readRule(ALPHA, JSON.stringify(rule(ALPHA, ["Alpha Widgets"], SHARED, over)));
  assert.deepEqual([read().rule.from, read({ check: OWN }).rule.from, read({ check: undefined }).rule.from], [[VENDOR], ["alpha.example.com"], []]);
  const wrong = { rule: [{ routes: [] }, { from: [VENDOR] }], source_key: [{ source_key: "edgar_1" }, { source_key: undefined }], names: [{ names: [] }, { names: "Alpha" }, { names: ["A"] }, { names: undefined }], prefix: [{ prefix: "" }],
    subject_without_name: [{ subject_without_name: false }], check: [{ check: null }, { check: { from: [VENDOR] } }], "check domains": [{ check: {} }, { check: { domains: [], sender: `a@${VENDOR}` } }, { check: { ...OWN, domains: [VENDOR] } }, { check: { own_domain: "alpha" } }],
    "check sender": [{ check: { domains: [VENDOR], sender: "Alpha <a@b.example>" } }], "check list_id": [{ check: { domains: [VENDOR], list_id: "<Alpha>" } }], "check needs sender or list_id": [{ check: { domains: [VENDOR] } }] };
  for (const [problem, list] of Object.entries(wrong)) for (const over of list) assert.deepEqual(read(over), { problem }, JSON.stringify(over));
});
