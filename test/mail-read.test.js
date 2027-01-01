// zenith-mail reads a mail by hand (mail/src/mime.js, text.js) and makes a story of it (story.js). Made-up mails only.
import test from "node:test";
import assert from "node:assert/strict";
import { readMail, readable, decode, field, DEPTH_MAX, PARTS_MAX } from "../mail/src/mime.js";
import { actsForReader, htmlText, linkless, shown, storyText as storyOfText, TEXT_MAX } from "../mail/src/text.js";
import { asksToConfirm, datesOf, storyOf, titleKey, titleOf, titlesOf } from "../mail/src/story.js";
import { readRule } from "../mail/src/rules.js";
import { DAY, LIST, NOW, RULE } from "./helpers/mail.js";
import { hookJsonImports } from "./helpers/worker-env.js";

const WWW = { hosts: ["www.example.org"], hide: LIST };
const storyText = (text, opts = WWW) => storyOfText(text, opts).text;
const bin = (bytes) => Buffer.from(bytes).toString("latin1");
const part = (type, body, more = "") => `Content-Type: ${type}\n${more}\n${body}\n`;
const multi = (kind, parts, b = "b1") => part(`multipart/${kind}; boundary="${b}"`, `preamble\n${parts.map((p) => `--${b}\n${p}`).join("")}--${b}--\nepilogue`);
const body = (raw) => readMail(raw).text.trim();

test("a plain mail, with CRLF or LF, folded fields and no content type", () => {
  const m = readMail("From: a@example.com\r\nSubject: One\r\n two\r\n\tthree\r\n\r\nLine 1\r\n\r\nLine 2\r\n");
  assert.equal(readable(field(m.fields, "subject")), "One two three");
  assert.equal(m.text, "Line 1\n\nLine 2\n");
  assert.equal(body("Subject: x\n\nbare"), "bare");
});

test("multipart: of an alternative the HTML, with the plain text below it when that says more, and the parts of a mixed mail together", () => {
  const alt = (plain, html = "<p>The TST crane is open.</p>") => multi("alternative", [part("text/plain", plain), part("text/html", html)], "in"), tidy = (raw) => storyText(readMail(raw).text);
  assert.equal(tidy(alt("The TST crane\nis open.")), "The TST crane is open.", "the same words once");
  assert.equal(tidy(alt("The TST crane is open. It closes at noon.")), "The TST crane is open.\n\nThe TST crane is open. It closes at noon.");
  for (const html of ['<img src="a.png">', '<a href="https://www.example.org/a"><img src="a.png"></a>', "<p>Port of TST</p>"]) assert.match(tidy(alt("The crane fell at 10:00.", html)), /(?:^|\n)The crane fell at 10:00\.$/, html);
  assert.equal(tidy(alt("", "<p>Only here.</p>")), "Only here.");
  const nested = multi("mixed", [multi("related", [alt("The TST crane is open."), part("image/png", "AAAA", "Content-Transfer-Encoding: base64\n")], "mid"), part("text/plain", "List footer"),
    part("text/plain", "a file", "Content-Disposition: attachment; filename=a.txt\n")]);
  assert.equal(tidy(nested), "The TST crane is open.\n\nList footer");
  assert.equal(body(multi("digest", [`\nSubject: Inner\n\nInner text\n`])), "Inner\n\nInner text");
  // A boundary that begins like the outer one, and a mail that ends before its last line.
  assert.equal(body(multi("mixed", [multi("mixed", [part("text/plain", "deep")], "b1x"), part("text/plain", "after")])), "deep\n\nafter");
  assert.equal(body(part("multipart/mixed; boundary=b1", "--b1\nContent-Type: text/plain\n\ncut off he")), "cut off he");
});

test("transfer encodings and character sets", () => {
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64").replace(/.{20}/g, "$&\n");
  assert.equal(body(part("text/plain; charset=UTF-8", b64("Größe: 5 € – fertig"), "Content-Transfer-Encoding: BASE64\n")), "Größe: 5 € – fertig");
  assert.equal(body(part("text/plain; charset=windows-1252", "Price =96 5 =80, caf=E9, one=\n line=  \n.", "Content-Transfer-Encoding: quoted-printable\n")), "Price – 5 €, café, one line.");
  assert.equal(body(`Content-Type: text/plain\n\n${bin([0x63, 0x61, 0x66, 0xe9])}`), "café", "no charset and not UTF-8");
  assert.equal(body(`Content-Type: text/plain; charset=us-ascii\n\n${bin(Buffer.from("café"))}`), "café", "UTF-8 under another name");
  assert.equal(body(`Content-Type: text/plain; charset=no-such-set\n\ncafé`.replace("é", bin(Buffer.from("é")))), "café");
  assert.equal(decode(bin([0xb1, 0xe2]), "iso-8859-2"), "ąâ");
  assert.equal(body(part("text/plain", "TST*", "Content-Transfer-Encoding: base64\n")).length, 2, "broken base64 is read as far as it goes");
});

test("encoded words: Q and B, a letter cut in two, raw UTF-8, and words that are none", () => {
  assert.equal(readable("=?utf-8?Q?Caf=C3=A9_open?= now"), "Café open now");
  assert.equal(readable("=?UTF-8?B?R3LDtg==?=\r\n =?UTF-8?B?w59l?="), "Größe");
  assert.equal(readable("=?utf-8?Q?a=C3?= =?utf-8?Q?=A9b?="), "aéb");
  assert.equal(readable(`=?utf-8?Q?TST_emer?=${" ".repeat(25)}=?utf-8?Q?gency?=`), "TST emergency", "however far apart");
  assert.equal(readable("=?iso-8859-1?Q?=E9?= =?windows-1252*en?Q?=96?="), "é–");
  assert.equal(readable(bin(Buffer.from("Größe"))), "Größe");
  for (const s of ["=?utf-8?X?abc?=", "=?utf-8?Q?abc", "a =? b"]) assert.equal(readable(s), s);
  assert.equal(readable("=?utf-8?Q?a=0D=0AX-Evil:_1?="), "a X-Evil: 1", "no line break gets out");
});

test("HTML: scripts, styles and comments gone, paragraphs kept, links beside the text", () => {
  const text = htmlText(`<html><head><title>T</title><style>p{}</style></head><body><!-- <p>no</p> --><script>if (a<b) x("</p>")</script>
    <h1>Crane&nbsp;TST</h1><p>5 &lt; 6 &amp; it&#146;s <b>b</b>ack&hellip; <a class=x href="https://www.example.org/a?x=1&amp;y=2">read</a></p>
    <div>one<br>two</div><table><tr><td>a</td><td>b</td></tr></table><a href='mailto:x@example.org'>m</a> 3 < 4</body></html>`);
  assert.equal(storyText(text), "Crane TST\n\n5 < 6 & it’s back… read\n\none\ntwo\n\na b\n\nm 3 < 4");
  assert.deepEqual(storyOfText(text, WWW).links, ["https://www.example.org/a?x=1&y=2"]);
  assert.match(shown(text), /back… <https:\/\/www\.example\.org\/a\?x=1&y=2> read/, "the operator sees where a link leads");
  assert.equal(storyText(htmlText("<p>a&#xe000;&#57345;b</p>\ue002")).replace("\ue002", ""), "ab", "a mail has no marks of its own");
  assert.equal(storyText(htmlText("<p>a<style>never closed <p>b")), "a\n\nnever closed\n\nb".replace("a\n\nnever", "anever"), "an open style tag does not swallow the story");
});

test("HTML names of characters that nobody sees do not stand in front of the story", () => {
  const news = "TST ordered 1,500 MW of load shed at 17:40.";
  assert.equal(storyText(htmlText(`<div style="display:none">${"&#847;&zwnj;&nbsp;&#8199;&#65279;&shy;".repeat(200)}</div><p>${news}</p>`)), news);
  assert.equal(storyText(htmlText(`<div>${"&zwj;&lrm;&rlm;&ensp;&emsp;&thinsp;".repeat(200)}</div><p>${news}</p>`)), news);
  assert.equal(storyText(htmlText("<p>Load&shy;shed&ensp;now &raquo; north &laquo;</p>")), "Loadshed now » north «");
});

test("broken and hostile mails are read in bounded time and never throw", () => {
  const big = 1_800_000, start = performance.now();
  for (const raw of ["", "\n", "no field at all\nsecond line", ":::", "Content-Type: multipart/mixed\n\nno boundary", "Content-Type: multipart/mixed; boundary=\"\"\n\n----\n\nx", "Content-Type: text/html\n\n<<<<",
    `Subject: ${"=?".repeat(5000)}\n\nx`, `Subject: ?=${" ".repeat(19_000)}x\n\n${"a \t".repeat(big / 3)}`, `Subject: ${"Re: ".repeat(5000)}\n\n${" ".repeat(big)}`, `From: ${"(".repeat(9000)}\n\nx`, `Subject: x\n${" y\n".repeat(50_000)}\n\nx`,
    `Content-Type: text/html\n\n${"<a href=".repeat(big / 8)}`, `Content-Type: text/html\n\n${"<style>".repeat(big / 7)}`, `Content-Type: text/html\n\n${"<!--".repeat(big / 4)}`, `Content-Type: text/html\n\n${"<p>".repeat(big / 3)}`,
    `Content-Type: multipart/mixed; boundary=b\n\n${"--b\n".repeat(big / 4)}`, `Content-Type: text/plain\n\n${" ".repeat(big)}x`, `Content-Type: text/plain\n\n${"http://".repeat(big / 7)}`, `Content-Type: text/plain\n\n${"https://urldefense.com/v3/__".repeat(big / 28)}`, `Content-Type: text/html\n\n${"<a href=https://a.b/c>".repeat(big / 22)}`, `Content-Type: text/html\n\n${"<td>".repeat(big / 4)}`, `X: ${"\r".repeat(big)}`,
    `Content-Transfer-Encoding: quoted-printable\n\n${"= ".repeat(big / 2)}`, `Subject: x\n\n${"\n".repeat(big)}x`, `Subject: x\n\nTo unsubscribe:\nhttps://a.example.org/b${" .".repeat(big / 2)}x`,
    `Subject: x\n\n${"unsubscribe ".repeat(big / 12)}`, `Subject: x\n\n${"unsubscribe here ".repeat(big / 17)}`, `Subject: x\n\n${"if you no longer wish to receive these ".repeat(big / 39)}`, `Subject: x\n\n${"click here to unsubscribe http://a.b ".repeat(big / 37)}`, `Subject: x\n\n${"confirm your subscription ".repeat(big / 26)}`]) {
    const m = readMail(raw);
    storyText(m.text);
    for (const f of m.fields) readable(f.value);
    assert.ok(m.text.length <= TEXT_MAX);
    asksToConfirm({ subject: "x", text: m.text });
  }
  assert.equal(body("no field at all\nsecond line"), "no field at all\nsecond line");
  assert.equal(body("Content-Type: multipart/mixed\n\nno boundary"), "no boundary");
  let deep = part("text/plain", "bottom");
  for (let i = 0; i < DEPTH_MAX + 5; i++) deep = multi("mixed", [deep], `d${i}x`);
  assert.equal(typeof body(deep), "string");
  assert.ok(body(multi("mixed", Array(PARTS_MAX + 50).fill(part("text/plain", "p")))).split("p").length <= PARTS_MAX + 1);
  assert.ok(performance.now() - start < 20_000, "linear");
});

test("a list's own sentences and links leave the text, and the story stays", () => {
  const text = "The closure ends at noon.\n\nSee https://www.example.org/n/1 and https://lists.example.org/confirm/abc.\n\n####\n\nTo unsubscribe from the TST-L list:\nhttps://lists.example.org/list?SUBED1=TST-L&A=1\n<mailto:tst-l-unsubscribe-request@lists.example.org>\n####\n";
  const out = storyText(text);
  assert.match(out, /^The closure ends at noon\.\n\nSee https:\/\/www\.example\.org\/n\/1 and/);
  assert.doesNotMatch(out, /unsubscribe|SUBED1|confirm|#/);
  assert.equal(storyText("Prices rose. Click here to unsubscribe. More tomorrow."), "Prices rose. More tomorrow.");
  assert.equal(storyText("Opt-out customers must update settings by June."), "Opt-out customers must update settings by June.");
  for (const l of ["unsub%73cribe?u=1", "a?OK=1", "a?x=1&token=abc", "verify/2", "confirm/abc", "confirm-subscription?u=1", "activate", "email-preferences.php", "subscribe", "opt-out", "a?action=unsubscribe", "a?SUBED1=x", "mailman/options/tst/me"])
    assert.ok(actsForReader(`https://x.example.org/${l}`), l);
  for (const l of ["bulletins/closure-7?id=5", "news/service-activation-4-march", "news/line-activated", "news/verified-visitor-report", "subscription-prices-2026", "bulletins/7?ticket=8", "news/unsubsidised-ferries", "confirmed/4", "ok/news", "verification"])
    assert.ok(!actsForReader(`https://www.example.org/${l}`), l);
  assert.deepEqual(storyOfText("Details: https://www.example.org/news/service-activation-4-march\nAll news: https://www.example.org/news", WWW).links, ["https://www.example.org/news/service-activation-4-march", "https://www.example.org/news"]);
});

test("the title: the subject as it is, but for Re: and Fwd: in front; a word in brackets can be the news", () => {
  const t = (s, text = "") => titleOf(s, text);
  for (const s of ["[TEST] Load shed ordered in north zone", "[DRILL] Load shed ordered in north zone", "[Load Restored] TST north zone status", "[EEA Level 3] Grid conditions at TST", "[Postponed] TST vote", "[EXTERNAL] [TST-L] Unit trip", "[TST-L] [UPDATED] Crane open", "[TST-L]", "Results: 5", "Re:"])
    assert.equal(t(s), s);
  assert.equal(t("RE: Fwd:FW : [Rescinded] TST order"), "[Rescinded] TST order");
  assert.equal(t("Re:Fwd: x"), "x");
  assert.equal(t("", "First line\nsecond"), "First line");
  assert.equal(t("", ""), "(no subject)");
  assert.equal(t("x".repeat(400)).length, 300);
});

test("the date: UTC, never later than the arrival nor many days older, and the arrival when there is none", () => {
  const now = new Date(NOW).toISOString(), p = (d) => datesOf(d, NOW).published;
  assert.equal(p("Wed, 4 Mar 2026 08:30:00 -0600 (CST)"), "2026-03-04T14:30:00.000Z");
  assert.equal(p("4 Mar 2026 08:30 GMT"), "2026-03-04T08:30:00.000Z");
  assert.equal(p("Wed, 4 Mar 2026 08:30:00"), "2026-03-04T08:30:00.000Z");
  assert.equal(p("Fri, 27 Feb 2026 16:00:00 +0000"), "2026-02-27T16:00:00.000Z", "days on the way");
  for (const d of ["Thu, 1 Jan 1970 00:00:00 +0000", "Fri, 27 Feb 2026 14:00:00 +0000", "", "yesterday", "garbage 1", "99 Foo 2026 10:00:00 +0000", "Thu, 5 Mar 2026 08:30:00 -0600"]) assert.equal(p(d), now, d);
  assert.deepEqual(datesOf("Fri, 27 Feb 2026 14:00:00 +0000", NOW), { published: now, sent: "2026-02-27T14:00:00.000Z", late: true }, "its real date is not lost");
  for (const d of ["", "Thu, 5 Mar 2026 08:30:00 -0600", "Fri, 27 Feb 2026 16:00:00 +0000"]) assert.deepEqual([datesOf(d, NOW).late, datesOf(d, NOW).sent], [false, p(d)], d);
});

test("a list's link that acts goes, whatever its address: by its label, by its sentence, by the line before it", () => {
  const u = "https://www.example.org/u/8fa31c", clean = (text) => storyOfText(text, WWW);
  for (const text of [`The crane is open.\n\nTo unsubscribe, click here:\n${u}`, `The crane is open.\n\nUnsubscribe\n\n<${u}>`, `The crane is open.\nIf you no longer wish to receive these, click ${u}`, `The crane is open.\nTo stop receiving these messages click here:\n${u}`,
    htmlText(`<p>The crane is open.</p><a href="${u}">Unsubscribe</a>`), htmlText(`<p>The crane is open.</p><a href="${u}">Manage your preferences</a> <a href="${u}">Confirm my subscription</a>`),
    htmlText(`<p>The crane is open.</p><p>To unsubscribe, <a href="${u}">click here</a>.</p>`), htmlText(`<p>The crane is open.</p><p>To unsubscribe:</p><p><a href="${u}">click here</a></p>`)])
    assert.deepEqual(clean(text), { text: "The crane is open.", links: [] }, text);
  assert.deepEqual(clean(htmlText(`<p><a href="${u}">Read the report</a> <a href="${u}2">Unsubscribe</a> <a href="${u}3">Confirm my subscription</a></p>`)), { text: "Read the report", links: [u] }, "side by side");
  // On another website than the rule's it goes in any case: there it may be a counter of the list.
  const other = clean("Details at https://click.example.net/x/abc and https://www.example.org/n/1\nmore");
  assert.deepEqual(other, { text: "Details at and https://www.example.org/n/1\nmore", links: ["https://www.example.org/n/1"] });
  assert.equal(clean("The island will stop receiving ferries on 5 March.").text, "The island will stop receiving ferries on 5 March.");
  assert.deepEqual(clean(htmlText(`<p><a href="${u}">Read the report</a> | <a href="${u}2">Unsubscribe</a></p>`)).links, [u]);
});

test("the story stays when it shares a line with the list's words", () => {
  const story = "Crane TST stopped at 10:00 and stays closed until Friday", u = "https://lists.example.org/u/1";
  assert.equal(storyText(htmlText(`<table><tr><td>${story}</td><td><a href="${u}">Unsubscribe</a></td></tr></table>`)), story);
  assert.equal(storyText(htmlText(`<table><tr><td>${story}</td><td>Unsubscribe here</td></tr></table>`)), story);
  assert.equal(storyText(`${story}, says the port authority Unsubscribe ${u}\nTST Port, Harbor Street`), `${story}, says the port authority\nTST Port, Harbor Street`);
  assert.equal(storyText(`Crane open Unsubscribe ${u}`), "Crane open");
  assert.equal(storyText(`Unsubscribe ${u}`), "Unsubscribe", "nothing else left: the text without its links");
});

test("a short alert in one line with the list's words stays whole, before them and behind them", () => {
  const u = "https://t.example/u", desk = "\nTST Operations Desk";
  for (const [text, story] of [[`EEA2 declared, shed load now - click here to unsubscribe ${u}`, "EEA2 declared, shed load now"], [`Unit 5 tripped, 900 MW lost (unsubscribe here: ${u})`, "Unit 5 tripped, 900 MW lost"],
    [`View this message in your browser: ${u} TST ordered 1,500 MW of load shed at 17:40. Hospitals are exempt.`, "TST ordered 1,500 MW of load shed at 17:40. Hospitals are exempt."],
    [`Unsubscribe: ${u} Unit 5 tripped, 900 MW lost`, "Unit 5 tripped, 900 MW lost"], [`To unsubscribe, visit ${u} The grid is short`, "The grid is short"], [`Click here to unsubscribe ${u} Go to shelter now`, "Go to shelter now"], [`Unsubscribe: ${u} Here is the order: shed 500 MW`, "Here is the order: shed 500 MW"],
    [`Click here to unsubscribe from this list: ${u} -5 °C at TST, shed load`, "-5 °C at TST, shed load"], [`If you no longer wish to receive these alerts, click ${u} EEA2 declared`, "EEA2 declared"],
    [`Unit 5 tripped (unsubscribe here) and 900 MW are lost`, "Unit 5 tripped and 900 MW are lost"], [`Unsubscribe here: ${u} Unit 5 tripped - click here to unsubscribe ${u}`, "Unit 5 tripped"]]) {
    assert.equal(storyText(text + desk), story + desk, text);
    assert.equal(storyText(htmlText(`<p>${text}</p><p>TST Operations Desk</p>`)), `${story}\n\nTST Operations Desk`, text);
  }
  assert.equal(storyText(htmlText(`<p>EEA2 declared, shed load now - <a href="${u}">click here to unsubscribe</a></p><p>TST</p>`)), "EEA2 declared, shed load now -\n\nTST");
  assert.equal(storyText(htmlText(`<p><a href="${u}">EEA2 declared, shed load now - click here to unsubscribe</a></p><p>TST</p>`)), "EEA2 declared, shed load now\n\nTST", "all of it in the link");
  assert.equal(storyText(htmlText(`<p>To unsubscribe, <a href="${u}">click here</a>. Unit 5 tripped</p><p>TST</p>`)), "Unit 5 tripped\n\nTST");
});

test("the list's own sentence leaves no words of it behind, and what it goes on with stays", () => {
  assert.equal(storyText("The crane is open.\n\nTo unsubscribe from the tariff, open a case by June 1."), "The crane is open.\n\nopen a case by June 1.");
  const u = "https://t.example/u";
  for (const line of [`If you no longer wish to receive these e-mails, click here to unsubscribe: ${u}`, `Click here to unsubscribe from all future TST alerts: ${u}`, `To stop receiving these messages, please click on this link: ${u}`, `To unsubscribe from this list, send an e-mail to leave-tst@lists.example.org`,
    `If you do not wish to receive further TST alerts, please follow the link below: ${u}`, "Click here to unsubscribe.", `View this email in your browser ${u}`])
    assert.equal(storyText(`The crane is open.\n\n${line}`), "The crane is open.", line);
});

test("the address the mail came to is in no text, title or link", () => {
  assert.doesNotMatch(storyText(`The crane is open.\nThis email was sent to ${LIST} by TST.`), /@|mail\.example\.com/);
  assert.equal(storyText(`Dear ${LIST.toUpperCase()}, the crane is open. Reader: tst-list=mail.example.com`), "Dear , the crane is open. Reader:");
  assert.deepEqual(storyOfText("See https://www.example.org/n/1?r=tst-list%40mail.example.com now", WWW), { text: "See now", links: [] });
});

test("a link that a mail filter wrapped is read as what it was", () => {
  assert.deepEqual(storyOfText("The report: https://urldefense.com/v3/__https://www.example.org/reports/7__;!!AbC!xyz$ is out", WWW), { text: "The report: https://www.example.org/reports/7 is out", links: ["https://www.example.org/reports/7"] });
  assert.equal(linkless("a https://x.example.org b"), "a   b");
});

test("a mail about the subscription itself, and real notices that look a little like it", () => {
  const asks = (subject, text) => asksToConfirm({ subject, text }), token = "3f2a9bd0c1e24f5a6b7c8d9e0f1a2b3c4d5e6f70";
  for (const [subject, text] of [["Command confirmation request (AB12CD)", "Your command SUBSCRIBE TST-L needs a confirmation."],
    [`confirm ${token}`, "We have received a request."], [`[TST-L] confirm ${token}`, ""],
    ["Your request", `Mailing list subscription confirmation notice for mailing list TST-L\n\nWe have received a request for subscription of your email address, "${LIST}", to the list. To confirm that you want to be added to this mailing list, simply reply.`],
    ["Subscription probe: TST-L - please confirm", 'You must reply to this message with "ok" to complete it.']]) assert.ok(asks(subject, text), subject);
  const footer = "\n\n-- \nYou are subscribed to the TST-L mailing list. This is the TST-L mailing list.\nTo unsubscribe: https://lists.example.org/unsubscribe?token=1";
  for (const [subject, text] of [["Confirmation of Survey Results for 4 March", "The results are confirmed. Read them on the site. https://www.example.org/confirmed/4"],
    ["Verify your account address before June", "Participants must verify your account address in the portal. https://www.example.org/verify"],
    ["Subscription fees change", "The subscription for survey data costs more."],
    ["Action required: confirm your account contacts by June 1", "Participants must verify your account contacts before June 1 or access is suspended."],
    ["Participant address verification deadline moved", "To complete the request, participants use the portal: https://www.example.org/verification"],
    ["Action required: verify account administrators", "Each participant must verify its administrators."],
    ["Email address change - please confirm", "The harbor desk has a new address. Please confirm that you have it."]]) assert.ok(!asks(subject, text + footer), subject);
});

test("a short notice with the list's footers is a story, whatever they say about the subscription", () => {
  const verify = "https://www.example.org/verify", plain = [
    ["Unit 5 outage", `Unit 5 was added to the outage list. Confirm status at ${verify}`], ["Unit 5 outage", `Unit 5 was added to the outage list, confirm status at ${verify}`],
    ["Unit 5 outage", `Confirm the outage at ${verify}`], ["Crane TST", "The crane is open."], ["TST workshop", `Sign up by Friday. Confirm your seat at ${verify}`],
    ["TST workshop moved", "Please reply to this message to confirm your seat."], ["Queue form", `To confirm that you want to be added to the port queue, use ${verify}`]];
  const footers = ["You have been subscribed to TST-L.", "You are now subscribed to TST-L.", "You are receiving this because you have been subscribed to the TST-L mailing list.", "You were added to the TST-L mailing list.",
    "Manage your subscription: https://lists.example.org/u?token=1", "To change your subscription, visit https://lists.example.org/u?token=1", "Thank you for subscribing to TST alerts."];
  for (const [subject, text] of plain) for (const footer of footers) for (const all of [`${text}\n\n${footer}`, `${footer}\n\n${text}`, `${text}\n${footer}`, htmlText(`<div>${text}</div><div>${footer}</div>`), htmlText(`<table><tr><td>${text}</td><td>${footer}</td></tr></table>`)])
    assert.ok(!asksToConfirm({ subject, text: all }), `${subject}: ${all}`);
  assert.ok(!asksToConfirm({ subject: "You have been subscribed to TST-L", text: "Welcome to the list." }), "a welcome does little harm as a story");
  assert.ok(asksToConfirm({ subject: "TST-L", text: "To confirm that you want to be\nremoved from this mailing list, reply." }));
});

test("a notice that speaks of a subscription, a password or a confirmation is a story, with any footer", () => {
  const footers = ["", "Manage your subscription: https://lists.example.org/u?token=1", "Your subscription was confirmed on 3 March 2025. Change it: https://lists.example.org/u?token=1",
    "To verify your e-mail address or change your subscription: https://lists.example.org/u?token=1", "Confirm your subscription settings: https://lists.example.org/u?token=1", "This is the TST-L mailing list.\nTo unsubscribe: https://lists.example.org/unsubscribe?token=1", "Thank you for subscribing to TST alerts."];
  for (const [subject, text] of [["API access", "All participants must verify their API subscription by June 1: https://www.example.org/verify"], ["Price feed", "Users with a subscription to the price feed must verify their address list at https://www.example.org/verify"],
    ["New feed", "To subscribe to the new feed, verify access at https://www.example.org/verify"], ["Fake mails", "Beware of mails that say \"confirm your subscription\". Report them: https://www.example.org/verify"], ["Fake mails", "Mails ask readers to confirm your subscription. They are fake. Check at https://www.example.org/verify"],
    ["Portal", "To change your password: log in and choose Profile."], ["Portal", "Reset your password: all users must do so before June 1."], ["Portal", "Your password: all users must reset it before June 1."],
    ["Emergency call at 17:45", "TST declared EEA3. Join the call now.\nYour password: 482913\nThe mailing list desk"], ["Welcome to the TST-L mailing list", "You are now subscribed.\n\nYour password: abcdef"],
    ["Outage feed", "All owners: verify your subscription to the outage feed. https://www.example.org/verify"], ["Capacity", "To receive capacity payments, complete your sign-up by June 1: https://www.example.org/activate"],
    ["Demand response", "Demand response: activate your sign-up now, https://www.example.org/portal?token=1"], ["Outage feed", "Please confirm your subscription to the outage data feed by June 1 in the portal: https://www.example.org/portal/verify"],
    ["Outage list", "To confirm that you want to be removed from the outage mailing list, owners must file by June 1."], ["Outage list", "To be added to the new outage mailing list, please confirm at https://www.example.org/verify"], ["Demand response", "Thank you for signing up for demand response. Click the link below to activate your account by June 1: https://www.example.org/activate"],
    ["Data", "Participants must complete the new data subscription form by June 1. Form: https://www.example.org/form"], ["Data subscription renewal", "Reply to this email by June 1 to confirm your contacts."],
    ["Outage feed", "Each owner must verify its subscription to the outage feed. https://www.example.org/portal/verify"], ["Portal", "Verify your account administrators by June 1. https://www.example.org/portal/verify"], ["Portal", "Verify your e-mail address in the portal by June 1. Activation code: TST2026"]])
    for (const footer of footers) for (const all of [`${text}\n\n${footer}`, `${footer}\n\n${text}`, htmlText(`<div>${text}</div><div>${footer}</div>`)]) assert.ok(!asksToConfirm({ subject, text: all }), `${subject}: ${all}`);
});

test("the other words for leaving a list go with their link, and a notice in the same words stays", () => {
  const u = "https://www.example.org/u/8fa31c";
  for (const line of ["To opt out, click", "To opt out of these e-mails, please visit", "To opt-out:", "To be removed from this list, visit", "To be removed from our mailing list, go to", "If you do not wish to receive these e-mails, click",
    "If you don't want to receive further TST alerts, click", "If you prefer not to receive these, click", "To leave this list", "To leave the TST-L mailing list, use", "To opt out of this service, click here:"])
    for (const text of [`The crane is open.\n\n${line} ${u}`, `The crane is open.\n\n${line}\n${u}`, `The crane is open. ${line} <${u}>.`, htmlText(`<p>The crane is open.</p><p>${line} <a href="${u}">here</a></p>`)])
      assert.deepEqual(storyOfText(text, WWW), { text: "The crane is open.", links: [] }, text);
  for (const s of ["Opt-out customers must update settings by June.", "To opt out of the tariff, customers must file by June.", "To opt out of this program, visit the port desk.", "To be removed from this list, a unit must pass a test.",
    "To be removed from the outage list, visit the port desk.", "Ships that want to leave this list must file.", "If you do not wish to receive power on 5 March, call the desk."]) assert.equal(storyText(s), s);
});

test("news in the list's own words stays in the text, and so does a headline behind the list's sentence", () => {
  for (const line of ["You are receiving this message because Unit 5 tripped at 10:00 and load was shed in the north zone.", "This message was sent to all participants in error: the 10:00 load shed order is cancelled.",
    "This message was sent to ops@example.org in error: the 10:00 load shed order is cancelled.", "Customers who want to unsubscribe from the time-of-use tariff must file by June 1.", "To unsubscribe from the tariff, customers must file by June 1.",
    "Customers who no longer wish to receive e-mail bills must file by June 1.", "Update your subscription by June 1, when the old price feed ends."])
    for (const text of [line, `${line}\nRestoration is expected at noon.`, `The crane is open. ${line}`]) assert.equal(storyText(text), text);
  const n = "https://www.example.org/n/7", headline = `<p><a href=${n}>Load shed ordered at 10:00</a></p>`;
  for (const top of ["You are receiving this e-mail because you signed up.", "To unsubscribe, click here", "Click here to unsubscribe.", "Unsubscribe"]) {
    const got = storyOfText(htmlText(`<p>${top}</p>${headline}`), WWW);
    assert.match(got.text, /Load shed ordered at 10:00$/, top);
    assert.deepEqual(got.links, [n], top);
  }
  const u = "https://www.example.org/u/8fa31c";
  for (const line of [`You can update your preferences or unsubscribe from this list: ${u}`, `You may unsubscribe at any time by clicking ${u}`, `If you wish to unsubscribe, visit ${u}`, `Unsubscribe here: ${u}`, `Unsubscribe from the TST-L list: ${u}`, `Manage your subscription: ${u}`, `Click here to update your preferences: ${u}`])
    assert.deepEqual(storyOfText(`The crane is open.\n${line}`, WWW), { text: "The crane is open.", links: [] }, line);
});

test("the titles a story may get: its own, its day, its time, its mark; an old mail always says when it was sent", async () => {
  hookJsonImports();
  const { normTitle } = await import("../worker/src/story.js");
  for (const t of ["[TST-L] [A] Daily “TST” Summary", "(note) Crane – 5.5% & $3", "ＴＳＴ  daily", "", "Größe"]) assert.equal(titleKey(t), normTitle(t), t);
  const dates = { sent: "2026-03-04T14:30:05.000Z", late: false }, days = ["4 Mar 2026", "4 Mar 2026, 14:30 UTC", "4 Mar 2026, 14:30:05 UTC", "4 Mar 2026, 14:30:05 UTC, 0123456789abcdef"];
  assert.deepEqual(titlesOf("Daily", dates, "0123456789abcdef"), ["Daily", ...days.map((d) => `Daily (${d})`)]);
  assert.deepEqual(titlesOf("Daily", { ...dates, late: true }, "0123456789abcdef"), days.map((d) => `Daily (sent ${d})`));
  assert.ok(titlesOf("x".repeat(300), { ...dates, late: true }, "0123456789abcdef").every((t) => t.length <= 300 && t.endsWith(")")));
});

test("the address: the notice's own, else the first good link, else the rule's page with a mark of the mail", async () => {
  const rule = readRule(LIST, JSON.stringify(RULE)).rule;
  const story = async (subject, links = [], over = {}, more = "") => { const text = `Text\n${links.join("\n")}`; return storyOf({ more: "", fields: Object.entries({ subject, ...over }).map(([name, value]) => ({ name, value })), text, body: text + more }, rule, NOW); };
  const at = (s) => (s.url.endsWith(`mail-${s.mark}`) ? s.url.slice(0, -s.mark.length) : null);
  assert.equal(at(await story("Bulletin 2026-117 posted", ["https://www.example.org/other"])), "https://www.example.org/bulletins/2026-117#mail-");
  const poor = ["http://www.example.org/plain", "https://www.example.org/", "https://www.example.org", "https://www.example.org/#top", "https://evil.example.net/a", "https://www.example.org.evil.example.net/a",
    "https://www.example.org@evil.example.net/a", "https://www.example.org/unsubscribe?u=1", "https://www.example.org/confirm/1", "https://www.example.org:8443/a", "javascript:alert(1)"];
  assert.equal(at(await story("News", [...poor, "https://www.example.org/a?id=1", "https://www.example.org/b"])), "https://www.example.org/a?id=1#mail-");
  assert.equal(at(await story("News", ["https://www.example.org/app#/notice/7"])), "https://www.example.org/app#/notice/7?mail-", "a page that its fragment picks");
  const bare = await story("News", poor);
  assert.match(bare.url, /^https:\/\/www\.example\.org\/lists#mail-[0-9a-f]{16}$/);
  assert.equal((await story("News", poor)).url, bare.url, "the same mail, the same address");
  assert.equal((await story("News", poor, { "message-id": "<2@x>" })).url, bare.url, "a message id may be written by anybody");
  assert.notEqual((await story("Other news", poor)).url, bare.url);
  assert.notEqual((await story("News", poor, { date: "Wed, 4 Mar 2026 08:30:00 -0600" })).url, bare.url);
  assert.notEqual((await story("News", poor, {}, "\nfile.pdf")).url, bare.url, "what is not read here");
});

test("a version of the text that adds no word to the story still counts for its link", async () => {
  const rule = readRule(LIST, JSON.stringify(RULE)).rule, mail = readMail(multi("alternative", [part("text/plain", "Read the report: https://www.example.org/r/7"), part("text/html", '<p><a href="https://click.example.net/x">Read the report</a></p>')]));
  const { url, body } = await storyOf(mail, rule, NOW);
  assert.deepEqual([url.replace(/#mail-[0-9a-f]{16}$/, ""), body], ["https://www.example.org/r/7", "Read the report"]);
});

test("mail that came back and answers by a machine are no stories; a list's own automatic mail is", async () => {
  const rule = readRule(LIST, JSON.stringify(RULE)).rule, of = async (fields) => (await storyOf({ fields: Object.entries({ subject: "TST news", ...fields }).map(([name, value]) => ({ name, value })), text: "x", more: "", body: "x" }, rule, NOW)).reason;
  for (const f of [{ "content-type": 'multipart/report; report-type=delivery-status; boundary="b"' }, { "auto-submitted": "auto-replied" }, { from: "Mail System <MAILER-DAEMON@lists.example.org>" }]) assert.equal(await of(f), "bounce", JSON.stringify(f));
  assert.equal(await of({ "auto-submitted": "auto-generated", from: "a@lists.example.org" }), undefined);
});
