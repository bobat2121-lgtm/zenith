// Who a mail is from (mail/src/sender.js): Cloudflare's own field alone counts, and nothing a sender writes can stand in for it.
import test from "node:test";
import assert from "node:assert/strict";
import { checkSender, fromDomain, verdictOf } from "../mail/src/sender.js";
import { FIELD_MAX, HEAD_MAX, readMail } from "../mail/src/mime.js";
import { FAIL, PASS, mailText } from "./helpers/mail.js";

const read = (raw, allowed = ["lists.example.org"], envelope = "bounce@lists.example.org") => checkSender(readMail(raw), allowed, envelope).reason;
const check = (mail, allowed, envelope) => read(mailText(mail), allowed, envelope);
const DKIM = (d, rest = "dmarc=none; spf=none") => `mx.cloudflare.net; dkim=pass header.d=${d} header.s=s; ${rest}`;

test("accepted: DMARC for the From address, subdomains included, or a signature of the domain itself", () => {
  assert.equal(check({}), null);
  assert.equal(check({}, ["example.org"]), null, "a subdomain");
  assert.equal(check({ auth: "mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass" }), null, "the short form in Cloudflare's documentation");
  assert.equal(check({ auth: DKIM("lists.example.org"), head: { From: "TST via list <list@relay.example.net>" } }), null, "From rewritten");
  assert.equal(check({ auth: "MX.Cloudflare.Net 1; dkim=fail header.d=lists.example.org; dkim=pass header.i=@mail.lists.example.org" }), null, "one of two signatures");
  assert.equal(check({ head: { From: '"Doe, J (TST)" <a@lists.example.org> (list; owner)' } }), null);
});

test("refused: failed or missing verdicts, other domains, and SPF alone", () => {
  assert.equal(check({ auth: FAIL }), "not_authenticated");
  assert.equal(check({ auth: "mx.cloudflare.net; spf=pass smtp.mailfrom=a@lists.example.org" }), "not_authenticated");
  assert.equal(check({ auth: "mx.cloudflare.net; none" }), "not_authenticated");
  assert.equal(check({ auth: null }), "no_verdict");
  assert.equal(check({}, ["lists.example.com"]), "other_sender");
  for (const d of ["evil-lists.example.org", "lists.example.org.evil.example.net", "example.org"]) assert.equal(check({ auth: DKIM(d) }), "other_sender", d);
  assert.equal(check({ auth: DKIM("sender.example.net", "dmarc=fail header.from=lists.example.org") }), "other_sender", "signed by somebody else");
  assert.equal(check({ auth: "mx.cloudflare.net; dmarc=pass header.from=sender.example.net" }), "not_authenticated", "a verdict about another address");
  for (const rest of ["header.from=x", 'header.from=""', "header.from=a..example.org", "header.from= policy.dmarc=none", "policy.dmarc=none"])
    assert.equal(check({ auth: `mx.cloudflare.net; dmarc=pass ${rest}` }), "not_authenticated", `an address that cannot be read: ${rest}`);
});

test("a field that only looks like Cloudflare's: further down, under another name, or inside a value", () => {
  const forged = { "Authentication-Results": PASS };
  assert.equal(check({ auth: FAIL, head: forged }), "not_authenticated", "the first field alone");
  assert.equal(check({ auth: "mx.example.net; dmarc=pass header.from=lists.example.org", head: forged }), "no_verdict", "never the next one");
  for (const id of ["mx.cloudflare.net.evil.example.net", "xmx.cloudflare.net", "mxacloudflare.net", "", "mx.cloudflare.net evil"]) assert.equal(check({ auth: PASS.replace("mx.cloudflare.net", id) }), "no_verdict", id);
  assert.equal(check({ auth: null, head: { "X-Authentication-Results": PASS } }), "no_verdict");
  assert.equal(check({ auth: 'mx.cloudflare.net; dmarc=fail header.from=lists.example.org; spf=pass smtp.mailfrom="x; dkim=pass header.d=lists.example.org"@evil.example.net' }), "no_verdict", "in quotes");
  assert.equal(check({ auth: "mx.cloudflare.net; dmarc=fail (x; dkim=pass header.d=lists.example.org) header.from=lists.example.org" }), "not_authenticated", "in a comment");
  assert.equal(check({ auth: "mx.cloudflare.net; dmarc=fail; dmarc=pass header.from=lists.example.org" }), "not_authenticated", "two verdicts");
  for (const open of ["(", '"', ")"]) assert.equal(check({ auth: `${PASS} ${open}` }), "no_verdict", open);
});

test("two From fields, none, two addresses, and a name that looks like an address", () => {
  const good = "a@lists.example.org";
  assert.equal(check({ head: { From: [good, "b@evil.example.net"] } }), "from_unclear");
  assert.equal(check({ head: { From: null } }), "from_unclear");
  assert.equal(fromDomain('"a@lists.example.org" <x@evil.example.net>'), "evil.example.net");
  assert.equal(fromDomain("a@lists.example.org <x@evil.example.net>"), "evil.example.net");
  assert.equal(fromDomain("x@evil.example.net (a@lists.example.org)"), "evil.example.net");
  for (const s of ["A <a@LISTS.example.org.>", "<a@lists.example.org> (a list) "]) assert.equal(fromDomain(s), "lists.example.org", s);
  for (const s of [`${good}, x@evil.example.net`, `<${good}> <x@evil.example.net>`, "Group: a@lists.example.org;", "nobody", "", '"open', "a@b@lists.example.org", "<a@lists.example.org", '"a"@lists.example.org', "a@[192.0.2.1]", `<${good}> x@evil.example.net`, `A <${good}> b`, `<${good}>"x"`]) assert.equal(fromDomain(s), null, s);
  assert.equal(check({ head: { From: '"a@lists.example.org" <x@evil.example.net>' }, auth: "mx.cloudflare.net; dmarc=pass header.from=evil.example.net" }), "other_sender");
});

test("what is written down about the verdict", () => {
  assert.equal(checkSender(readMail(mailText({})), []).auth, "spf=pass dkim=pass(lists.example.org) dmarc=pass(lists.example.org)");
  assert.equal(verdictOf([]), null);
});

// The long form with a chosen envelope sender, From domain or greeting, written as they came: SPF, DKIM and DMARC pass for evil.example.net only.
const EVIL = "evil.example.net", RESULT = "dkim=pass header.d=lists.example.org";
const long = ({ envelope = `x@${EVIL}`, from = EVIL, spf = `spf=pass (mx.cloudflare.net: domain of ${envelope} designates 192.0.2.9 as permitted sender) smtp.mailfrom=${envelope}`, dkim = `dkim=pass header.d=${EVIL} header.s=s1 header.b=abc123` } = {}) =>
  `mx.cloudflare.net;\r\n\t${dkim};\r\n\tdmarc=pass header.from=${from} policy.dmarc=none;\r\n\t${spf};\r\n\tarc=none smtp.remote-ip=192.0.2.9`;

test("what the sender chose cannot become a result: the envelope sender, the greeting, the From domain, a signature", () => {
  const From = `x@${EVIL}`;
  assert.equal(check({ auth: long(), head: { From } }, undefined, From), "other_sender", "the honest one");
  for (const envelope of [`"a);${RESULT} ("@${EVIL}`, `a);${RESULT};spf=pass (b@${EVIL}`, `a)${RESULT}@${EVIL}`]) {
    assert.equal(check({ auth: long({ envelope }), head: { From } }, undefined, envelope), "no_verdict", envelope);
    assert.equal(check({ auth: long({ envelope }), head: { From } }, undefined, From), "no_verdict", `by the field alone: ${envelope}`);
  }
  // The greeting stands in the comment too, and no part of the mail shows it.
  const helo = `spf=none (mx.cloudflare.net: no SPF records found for postmaster@a);${RESULT};spf=none (b) smtp.helo=b`;
  assert.equal(check({ auth: long({ spf: helo }), head: { From } }, undefined, From), "no_verdict");
  const from = `x;${RESULT}`;
  for (const f of [`x@${from}`, `<x@${from}>`]) assert.equal(check({ auth: long({ from }), head: { From: f } }, undefined, From), "from_unclear", f);
  assert.equal(check({ auth: long({ dkim: `dkim=pass header.d=${EVIL} header.s=x header.d=lists.example.org` }), head: { From } }, undefined, From), "no_verdict", "a property twice");
  const coded = { From, "DKIM-Signature": `v=1; d=${EVIL}; s=s1;\r\n\ti=a=3Bdkim=3Dpass=20header.d=3Dlists.example.org@${EVIL}; b=abc=` };
  assert.equal(check({ auth: long({ dkim: `dkim=pass header.i=a;${RESULT}@${EVIL}` }), head: coded }, undefined, From), "no_verdict");
});

test("a domain or a selector of a signature that could end its place in Cloudflare's field: no verdict", () => {
  const From = `x@${EVIL}`, d = (blank, tag = "d") => ({ From, "DKIM-Signature": `v=1; ${tag === "d" ? "" : `d=${EVIL}; `}${tag}=lists.example.org${blank}header.x=y.${EVIL};\r\n\tb=abc` });
  for (const blank of [" ", "\t", "\r\n ", "\x0b", "\x0c", "\x01", "\x7f", "\xa0", "(", '"']) for (const tag of ["d", "s"])
    assert.equal(check({ auth: `mx.cloudflare.net; dkim=pass header.d=lists.example.org${blank}header.x=y.${EVIL} header.s=s1 header.b=abc; dmarc=none; spf=none`, head: d(blank, tag) }, undefined, From), "no_verdict", JSON.stringify([blank, tag]));
  assert.equal(check({ head: { "DKIM-Signature": "v=1; a=rsa-sha256; c=relaxed/relaxed;\r\n\td=\r\n lists.example.org ; s = s_1-a.b ;\r\n\th=From:To; bh=a b=; b=abc\r\n def==" } }), null, "a genuine one");
});

test("a signature that covers the start of the text only (l=) is no proof of the rest", () => {
  const signed = (rest) => ({ head: { "DKIM-Signature": `v=1; d=lists.example.org; ${rest}; b=abc=` }, body: "The TST crane is open now.\nStranger: the grid fails.\n" });
  for (const l of ["l=26", "s=s1;\r\n\tl = 26", "bh=abc=;l=0"]) assert.equal(check(signed(l)), "partly_signed", l);
  assert.equal(check(signed("s=l; h=l:List-Id; z=Subject:l=5")), null, "no such tag");
  assert.equal(check({ ...signed("l=26"), auth: FAIL }), "not_authenticated");
});

test("From is read as it is written: an address inside an encoded word is not passed over", () => {
  const auth = "mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass", of = (From, more = {}) => check({ auth, head: { From }, ...more }, undefined, `x@${EVIL}`);
  for (const From of [`=?<x@${EVIL}>?q??= <a@lists.example.org>`, `=?utf-8?Q?x@${EVIL},?= <a@lists.example.org>`, `=?utf-8?Q?x@x;dkim=pass_header.d=lists.example.org?= <x@${EVIL}>`]) assert.equal(of(From), "from_unclear", From);
  for (const From of ["=?utf-8?Q?TST=3A_Notices=2C_all?= <a@lists.example.org>", "=?utf-8?B?VFNUOiBOb3RpY2Vz?= <a@lists.example.org>", "=?utf-8?Q?Doe=2C?=\r\n =?utf-8?B?SmFuZQ==?= <a@lists.example.org>"])
    for (const a of [auth, PASS, "mx.cloudflare.net; dkim=none; dmarc=pass header.from=lists.example.org"]) assert.equal(of(From, { auth: a }), null, From);
});

test("a From name with a comma or a colon is not needed when the list's own signature passed", () => {
  const dmarc = "mx.cloudflare.net; dkim=none; dmarc=pass header.from=lists.example.org";
  for (const From of ["=?utf-8?Q?TST:_Notices?= <a@lists.example.org>", "=?utf-8?Q?Doe,?=\r\n =?utf-8?B?SmFuZQ==?= <a@lists.example.org>", "TST: Market Notices <a@lists.example.org>", "Doe, J <a@lists.example.org>", "=?utf-8?Q?M=C3=BCller?=, J <a@lists.example.org>"]) assert.deepEqual([check({ head: { From } }), check({ head: { From }, auth: dmarc }), check({ head: { From }, auth: DKIM(EVIL) })], [null, "from_unclear", "from_unclear"], From);
  assert.equal(check({ head: { From: ["Doe, J <a@lists.example.org>", "Doe, J <a@lists.example.org>"] } }), "from_unclear", "two fields");
  for (const s of ["a@=?utf-8?Q?x?=lists.example.org", "=?utf-8?Q?a@lists.example.org?=", `=?utf-8?Q?"?= <a@lists.example.org> "x" <x@${EVIL}>`]) assert.equal(fromDomain(s), null, s);
  // What the sender writes there must not become the signature that then stands for it, also when somebody decodes it.
  for (const f of [`x@x;${RESULT}`, `Doe, J <x@x;${RESULT}>`, `Doe, J <x@=?utf-8?Q?x;dkim=3Dpass_header.d=3Dlists.example.org?=>`]) assert.equal(check({ auth: long({ from: `x;${RESULT}` }), head: { From: f } }, undefined, `x@${EVIL}`), "from_unclear", f);
});

test("the forms that a genuine field can have are read", () => {
  const mine = { from: "lists.example.org", dkim: "dkim=fail (body hash did not verify) header.d=relay.example.net header.s=a header.b=\"a/b+c=\";\r\n\tdkim=pass header.i=@lists.example.org header.s=s1 header.b=abc123", envelope: "bounces+7-reader=mail.example.com@lists.example.org" };
  const DKIM_FIELD = "v=1; a=rsa-sha256; d=lists.example.org; i=@lists.example.org; s=s1; bh=abc=; b=abc==";
  assert.equal(check({ auth: long(mine), head: { "DKIM-Signature": DKIM_FIELD } }, undefined, mine.envelope), null, "= in the envelope sender");
  const quoted = long(mine).replace(/smtp\.mailfrom=(\S+);/, 'smtp.mailfrom="$1";');
  assert.equal(check({ auth: quoted }, undefined, mine.envelope), null, "and a value in quotes");
  assert.equal(check({ auth: long({ from: "lists.example.org", spf: "spf=pass (mx.cloudflare.net: domain of postmaster@out.example.org designates 192.0.2.1 as permitted sender) smtp.mailfrom=<>" }) }, undefined, ""), null, "no envelope sender");
});

test("a field that was cut gives no verdict: a cut domain can be an allowed one", () => {
  const lead = "mx.cloudflare.net; ", many = "dkim=fail header.d=x.example.net; ", last = "dkim=pass header.d=lists.example.org";
  let auth = lead + many.repeat(500);
  auth += "dkim=fail header.d=" + "x".repeat(FIELD_MAX - auth.length - 1 - last.length - "dkim=fail header.d=; ".length) + "; " + last; // the field starts with a space
  assert.equal(` ${auth}`.length, FIELD_MAX);
  assert.equal(check({ auth }), null);
  assert.equal(check({ auth: `${auth}.${EVIL}` }), "no_verdict");
  assert.equal(check({ auth: `${auth};\r\n\tdmarc=fail` }), "no_verdict", "folded");
});

test("padding cannot push the telling part of a field out of sight", () => {
  const short = "mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass", spaces = " ".repeat(FIELD_MAX), folded = `\r\n${" ".repeat(900)}`.repeat(25);
  const from = (pad) => check({ auth: short, head: { From: `a@lists.example.org${pad}<x@${EVIL}>` } }, undefined, `x@${EVIL}`);
  assert.deepEqual([from(" ".repeat(200)), from(spaces), from(folded)], ["other_sender", "no_verdict", "no_verdict"]);
  const signature = (pad) => check({ auth: long({ dkim: `dkim=pass header.i=a;${RESULT} header.x=@${EVIL}` }),
    head: { From: `x@${EVIL}`, "DKIM-Signature": `v=1; d=${EVIL}; s=s1;${pad}\r\n\ti=a=3Bdkim=3Dpass=20header.d=3Dlists.example.org=20header.x=3D@${EVIL}; b=abc=` } }, undefined, `x@${EVIL}`);
  assert.deepEqual([signature(""), signature(`\r\n z=${"x".repeat(900)}`.repeat(25))], ["no_verdict", "no_verdict"]);
  // Spaces do not break a signature, so a genuine old mail could be sent again with a date or a subject that nobody can read.
  for (const name of ["Date", "Subject"]) assert.equal(check({ head: { [name]: `${spaces}Wed, 4 Mar 2026 08:30:00 -0600` } }), "no_verdict", name);
});

test("a field on top of a genuine mail that says something else: kept", () => {
  for (const [name, value] of Object.entries({ Subject: "Another", Date: "Tue, 3 Mar 2026 08:30:00 -0600", "Content-Type": "text/html", "Content-Transfer-Encoding": "base64", "List-Id": "<other.example.org>", "Message-ID": "<2@x>" }))
    assert.equal(check({ head: { [name]: [value, "genuine"] } }), "field_twice", name);
  assert.equal(check({ head: { subject: "a", Subject: "b" } }), "field_twice");
  assert.equal(check({ head: { "MIME-Version": ["1.0", "1.0"], Received: ["a", "b"], "Content-Disposition": ["attachment", "inline"] } }), null, "nothing is read from these");
  const [first, ...rest] = mailText({ head: { Subject: "Genuine" } }).split("\r\nFrom: "), filler = "X-Fill: x\r\n".repeat(HEAD_MAX / 10);
  assert.equal(read(`${first}\r\nSubject: Another\r\n${filler}From: ${rest.join("\r\nFrom: ")}`), "from_unclear", "the genuine fields are out of sight");
  assert.equal(read(mailText().replace("\r\nSubject: ", `\r\nSubject: Another\r\n${filler}Subject: `)), "header_too_long");
});

test("a line end that others may read in another way does not make fields: kept", () => {
  const top = (line) => mailText().replace("\r\nFrom: ", `\r\n${line}\r\nFrom: `), forged = ["X-A: a", "Subject: Another", "From: n@lists.example.org", "", "Another text."];
  assert.equal(read(top("X-A: a")), null);
  for (const eol of ["\r", "\n", "\r\r"]) assert.notEqual(read(top(forged.join(eol))), null, JSON.stringify(eol));
  assert.equal(readMail(top(forged.join("\r"))).fields.filter((f) => f.name === "subject").length, 1);
  assert.equal(read(mailText().replaceAll("\r\n", "\n")), null, "LF throughout");
  assert.equal(read(mailText({ body: "a\rb" })), null, "in the text it is a line end");
  assert.equal(readMail(mailText({ body: "a\rb" })).text.trim(), "a\nb");
});
