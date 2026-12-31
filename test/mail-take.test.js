// zenith-mail end to end in memory (mail/src/take.js): what comes in, what is filed, what is kept, the cron, and that nothing
// is lost or filed wrongly. Made-up lists and sources only.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { POOL_SQL, RAW_MAX, SQL, STRANGER_MAX, take } from "../mail/src/take.js";
import { readRule } from "../mail/src/rules.js";
import { pull } from "../feed/src/pull.js";
import { poolDb } from "./stubs/pool.js";
import { FAIL, KEY, LIST, MINUTE, NOW, DAY, BRIDGE_KEY, PASS, RULE, arrive, items, mailEnv, mails, mailText, messageOf, runTick, setRule } from "./helpers/mail.js";
import { feedEnv, quiet, subscribe, tap, TOKENS, iso } from "./helpers/feed.js";

const pool = (reply) => ({ prepare: () => ({ bind: () => ({ run: async () => reply(), first: async () => reply() }) }) });
const down = () => pool(() => { throw new Error("D1_ERROR: made up"); });

test("an accepted mail becomes one row of the pool, as the pool's own reader writes it", async () => {
  const env = mailEnv();
  const row = await arrive(env, { head: { Subject: "[TST-L] Bulletin 2026-117: crane open" } });
  assert.deepEqual([row.state, row.reason, row.next_at, row.source_key, row.tries, row.cut], ["filed", null, null, KEY, 0, 0]);
  assert.match(row.pool_url, /^https:\/\/www\.example\.org\/bulletins\/2026-117#mail-[0-9a-f]{16}$/);
  assert.deepEqual(items(env), [{ id: 1, source_key: KEY, url: row.pool_url, title: "[TST-L] Bulletin 2026-117: crane open", published: "2026-03-04T14:30:00.000Z",
    category: null, first_seen: iso(NOW), notified: 0, body: "The TST harbor crane is open again." }]);
  assert.equal(row.auth, "spf=pass dkim=pass(lists.example.org) dmarc=pass(lists.example.org)");
  assert.equal(row.header_from, "TST Lists <notices@lists.example.org>");
  assert.match(row.raw, /^Received: /);
});

test("a mail goes by its subject or its list to the first route that fits, and is kept when none does", async () => {
  const env = mailEnv();
  assert.equal((await arrive(env, { head: { Subject: "Planned BRIDGE work at TST" } })).source_key, BRIDGE_KEY);
  assert.equal((await arrive(env)).source_key, KEY);
  setRule(env, { routes: [{ match: "tst-l.lists.example.org", source_key: BRIDGE_KEY }] });
  assert.equal((await arrive(env)).source_key, BRIDGE_KEY, "by the List-Id");
  const row = await arrive(env, { head: { "List-Id": null } });
  assert.deepEqual([row.state, row.reason, items(env).length], ["kept", "no_route", 3]);
});

test("a wrong recipient, a sender without proof and a look-alike field: kept with a reason, and the pool hears nothing", async () => {
  const env = mailEnv();
  const cases = [[await arrive(env, {}, { to: "other@mail.example.com" }), "no_rule"], [await arrive(env, { auth: FAIL }), "not_authenticated"],
    [await arrive(env, { auth: null }), "no_verdict"], [await arrive(env, { auth: FAIL, head: { "Authentication-Results": PASS } }), "not_authenticated"]];
  for (const [row, reason] of cases) assert.deepEqual([row.state, row.reason, row.next_at, row.pool_url], ["kept", reason, null, null]);
  assert.deepEqual(env.POOL.log, []);
  assert.equal((await arrive(env, {}, { to: LIST.toUpperCase() })).state, "filed");
});

test("the same mail twice is known; any other mail is a story with an address and a title of its own", async () => {
  const env = mailEnv(), notice = { head: { Subject: "Bulletin 2026-117: crane open", "Message-ID": "<1@lists.example.org>" } };
  await arrive(env, notice);
  for (const over of [{}, { "Message-ID": "<2@lists.example.org>" }, { "X-Seen": "1" }]) assert.equal((await arrive(env, { head: { ...notice.head, ...over } }, { now: NOW + DAY })).state, "known", JSON.stringify(over));
  const fixed = await arrive(env, { ...notice, body: "CORRECTION: the crane stays closed until June." });
  assert.deepEqual([fixed.state, fixed.title], ["filed", "Bulletin 2026-117: crane open (4 Mar 2026)"], "a correction under the same number and subject");
  assert.equal((await arrive(env, notice)).state, "known", "the first one once more, after the correction");
  const again = await arrive(env, { head: { ...notice.head, Date: "Thu, 5 Mar 2026 08:30:00 -0600" } }, { now: NOW + DAY });
  assert.deepEqual([again.state, again.title], ["filed", "Bulletin 2026-117: crane open (5 Mar 2026)"], "issued again");
  const daily = (day) => ({ head: { Subject: "Daily TST summary" }, body: `Load on day ${day}. https://www.example.org/daily` });
  const pages = [await arrive(env, daily(1)), await arrive(env, daily(2))].map((r) => { assert.equal(r.state, "filed"); return r.pool_url; });
  for (const url of pages) assert.match(url, /^https:\/\/www\.example\.org\/daily#mail-[0-9a-f]{16}$/);
  const all = items(env);
  assert.deepEqual([all.length, new Set(all.map((i) => i.url)).size, new Set(all.map((i) => i.title)).size], [5, 5, 5]);
});

test("a mail that a stranger sends again, days or weeks later, is filed once; an old mail never seen before says how old it is", async () => {
  for (const [subject, body] of [["TST grid emergency", "Load is shed."], ["TST grid emergency", "Load is shed. https://www.example.org/alerts"], ["Bulletin 2026-120: grid emergency", "Load is shed."]]) {
    const env = mailEnv(), raw = mailText({ head: { Subject: subject }, body });
    assert.equal((await arrive(env, raw)).state, "filed");
    await arrive(env, { head: { Subject: subject, Date: "Wed, 4 Mar 2026 08:50:00 -0600" }, body: "CORRECTION: no load is shed." });
    for (const days of [1, 4, 6, 30]) {
      assert.equal((await arrive(env, raw, { now: NOW + days * DAY })).state, "known", `${days}: ${subject}`);
      assert.equal((await arrive(env, raw.replace("Date: Wed, 4", "Date: Wed,\r\n  4").replace("Load is", "Load  is"), { now: NOW + days * DAY })).state, "known", "with spaces that a signature allows");
    }
    env.DB.exec("DELETE FROM mails");
    assert.equal((await arrive(env, raw, { now: NOW + 200 * DAY })).state, "known", "when only the pool remembers it");
    assert.equal(items(env).length, 2);
  }
  const env = mailEnv(), old = await arrive(env, { head: { Subject: "TST grid emergency" } }, { now: NOW + 30 * DAY });
  assert.deepEqual([old.state, old.title, old.published], ["filed", "TST grid emergency (sent 4 Mar 2026)", iso(NOW + 30 * DAY)]);
});

test("spaces that a signature allows, however many and wherever, never make another mail or hide a word of the first", async () => {
  const words = "The load shed order is not in force. It was sent in error. All units stay on.", html = `<p>${words}</p>`;
  const alternative = `--b\nContent-Type: text/plain\n\nUse an HTML program.\n--b\nContent-Type: text/html\n\n${html}\n--b--\n`;
  const kinds = { plain: [{ body: words }, words], html: [{ body: html, type: "text/html" }, words], alternative: [{ body: alternative, type: "multipart/alternative; boundary=b" }, `${words}\n\nUse an HTML program.`] };
  for (const [kind, [mail, text]] of Object.entries(kinds)) {
    const raw = mailText({ ...mail, head: { Subject: "=?utf-8?Q?TST_grid_emer?= =?utf-8?Q?gency_in_the_north?=" } });
    const pads = [["order is ", `order is${" ".repeat(1_800_000)}`], ["order is ", `order is${" \t".repeat(125_000)}`], ["It was sent ", `It was sent${" ".repeat(1_800_000)}`], ["emer?= =?", `emer?=${" ".repeat(25)}=?`], ["Subject: ", `Subject:${" ".repeat(400_000)}`],
      ["north?=\r\n", `north?=${" ".repeat(400_000)}\r\n`], ["on.", `on.`.concat(kind === "plain" ? "  \r\n".repeat(400_000) : "")]];
    if (kind === "alternative") pads.push(["text/html\r\n\r\n", "text/html\r\n \r\n"], ["text/plain\r\n\r\n", "text/plain\r\n\t \r\n"]);
    for (const [at, pad] of pads) {
      assert.ok(raw.includes(at), at);
      const replay = raw.replace(at, pad);
      for (const order of [[raw, replay], [replay, raw]]) {
        const env = mailEnv(), states = [];
        for (const m of order) states.push((await arrive(env, m, { now: NOW + states.length * 30 * DAY })).state);
        assert.deepEqual([states, items(env).map((i) => [i.title, i.body])], [["filed", "known"], [["TST grid emergency in the north", text]]], `${kind}: ${at}`);
      }
    }
  }
});

test("a field that a stranger puts on top of a genuine mail hides no word of it, whichever comes first", async () => {
  for (const [text, page] of [["No link here, load is shed at noon.", "lists"], ["Load is shed. https://www.example.org/alerts", "alerts"]]) {
    const raw = mailText({ body: text, type: null }), top = (line) => raw.replace("\r\nFrom: ", `\r\n${line}\r\nFrom: `);
    for (const line of ["Content-Disposition: attachment", "Content-Transfer-Encoding: base64", "Content-Type: image/png"]) for (const order of [[raw, top(line)], [top(line), raw]]) {
      const env = mailEnv();
      for (const m of order) await arrive(env, m);
      const all = items(env);
      assert.equal(all.filter((i) => i.body === text && i.url.startsWith(`https://www.example.org/${page}#mail-`)).length, 1, line);
      assert.equal(all.length, line.includes("Disposition") ? 1 : 2);
    }
  }
});

test("a plain part that only says to open the HTML does not stand for the story", async () => {
  const env = mailEnv(), story = "Rolling outages were ordered in the north zone at 10:00. They last until noon at the latest. Hospitals are exempt.", footer = "<p>TST Lists, 1 Harbor Street</p><p><a href='https://lists.example.org/unsubscribe/1'>Unsubscribe</a></p>";
  const start = "This message contains graphics. If you do not see the graphics, click here to view:", links = " https://lists.example.org/view/1";
  for (const size of [83, 161, 245, 270]) for (const end of ["", footer]) for (const times of [1, 6]) {
    const plain = start.padEnd(size, " TST Lists, 1 Harbor Street, Port of TST."), html = `<p>${story}</p>`.repeat(times) + end;
    const row = await arrive(env, { type: 'multipart/alternative; boundary="b"', body: `--b\nContent-Type: text/plain\n\n${plain}${links}\n--b\nContent-Type: text/html\n\n${html}\n--b--\n` });
    assert.equal(row.state, "filed");
    assert.ok(items(env).pop().body.startsWith(story), `${size} ${times}`);
  }
});

test("a word in brackets before the subject reaches the grader", async () => {
  const env = mailEnv(), titles = [];
  for (const Subject of ["Load shed ordered in north zone", "[DRILL] Load shed ordered in north zone", "[Load Shed] TST north zone status", "[Load Restored] TST north zone status"]) titles.push((await arrive(env, { head: { Subject } })).title);
  assert.deepEqual(titles, ["Load shed ordered in north zone", "[DRILL] Load shed ordered in north zone (4 Mar 2026)", "[Load Shed] TST north zone status", "[Load Restored] TST north zone status (4 Mar 2026)"]);
});

test("mails under one subject have titles of their own, and a mail that is judged again keeps its title", async () => {
  const env = mailEnv(), daily = (day, over) => arrive(env, { head: { Subject: "[TST-L] Daily TST summary", Date: `${day} Mar 2026 08:00:00 +0000` }, body: `Load on day ${day}.` }, { now: NOW + (day - 4) * DAY, ...over });
  const titles = [];
  for (const day of [4, 5, 6]) titles.push((await daily(day)).title);
  assert.deepEqual(titles, ["[TST-L] Daily TST summary", "[TST-L] Daily TST summary (5 Mar 2026)", "[TST-L] Daily TST summary (6 Mar 2026)"]);
  env.DB.exec(`UPDATE mails SET next_at = '${iso(NOW)}'`);
  await runTick(env, NOW + 3 * DAY);
  assert.deepEqual([mails(env).map((m) => [m.title, m.state]), items(env).length], [titles.map((t) => [t, "known"]), 3]);
  assert.match(JSON.stringify(env.DB.rows(`EXPLAIN QUERY PLAN ${SQL.title}`, 1, "t", "x", "m")), /USING (?:COVERING )?INDEX mails_title/);
});

test("an older mail that is judged after a newer one does not take its title", async () => {
  const env = mailEnv({ rule: { routes: [{ match: "nothing", source_key: KEY }] } }), daily = (day) => arrive(env, { head: { Subject: "Daily TST harbor summary", Date: `${day} Mar 2026 08:00:00 +0000` }, body: `Ships on day ${day}.` }, { now: NOW + (day - 4) * DAY });
  assert.equal((await daily(4)).reason, "no_route");
  setRule(env);
  assert.equal((await daily(5)).title, "Daily TST harbor summary");
  env.DB.exec(`UPDATE mails SET next_at = '${iso(NOW)}' WHERE id = 1`);
  await runTick(env, NOW + 2 * DAY);
  assert.deepEqual(mails(env).map((m) => [m.state, m.title]), [["filed", "Daily TST harbor summary (4 Mar 2026)"], ["filed", "Daily TST harbor summary"]]);
});

test("mails under one subject that come at the same moment do not take the same title", async () => {
  const slow = (db) => ({ prepare: (sql) => ({ bind: (...args) => { const s = db.prepare(sql).bind(...args), late = (how) => async () => { await new Promise((ok) => setTimeout(ok, 5)); const out = await s[how](); await new Promise((ok) => setTimeout(ok, 5)); return out; }; return { run: late("run"), first: late("first"), all: late("all") }; } }) });
  const env = mailEnv(), delayed = { ...env, DB: slow(env.DB) };
  await quiet(() => Promise.all([0, 0, 3].map(async (ms, i) => {
    await new Promise((ok) => setTimeout(ok, ms));
    await take(messageOf(mailText({ head: { Subject: "New TST notice" }, body: `Text ${i}` })), delayed, { now: NOW + ms });
  })));
  assert.deepEqual(items(env).map((i) => i.title).sort(), ["New TST notice", "New TST notice (4 Mar 2026)", "New TST notice (4 Mar 2026, 14:30 UTC)"]);
  const same = mailText({ body: "One mail, sent to two addresses." });
  await quiet(() => Promise.all([1, 2].map(() => take(messageOf(same), delayed, { now: NOW }))));
  assert.deepEqual([items(env).length, mails(env).slice(-2).map((m) => m.state).sort()], [4, ["filed", "known"]]);
});

test("an alert that comes again in the same words is a new story, however soon, also after its cancellation", async () => {
  for (const body of ["TST grid alert in effect. https://www.example.org/alerts", "TST grid alert in effect."]) {
    const env = mailEnv(), send = (minutes, Subject = "TST grid alert issued") => arrive(env, { head: { Subject, Date: new Date(NOW + minutes * MINUTE).toUTCString() }, body }, { now: NOW + minutes * MINUTE }), titles = [];
    for (const [minutes, subject] of [[0], [60, "TST grid alert cancelled"], [150], [40 * 24 * 60]]) {
      const r = await send(minutes, subject);
      assert.equal(r.state, "filed", `${minutes}: ${body}`);
      titles.push(r.title);
    }
    assert.deepEqual(titles, ["TST grid alert issued", "TST grid alert cancelled", "TST grid alert issued (4 Mar 2026)", "TST grid alert issued (13 Apr 2026)"]);
  }
  // Open, closed, open within the hour; and a sender without a Date who uses one Message-ID for all.
  const env = mailEnv(), one = { Subject: "TST harbor notice", "Message-ID": "<1@lists.example.org>", Date: null };
  const say = (minutes, text) => arrive(env, { head: one, body: `The crane is ${text}. https://www.example.org/crane` }, { now: NOW + minutes * MINUTE });
  assert.deepEqual([await say(0, "open"), await say(20, "closed"), await say(40, "open")].map((r) => [r.state, r.title]),
    [["filed", "TST harbor notice"], ["filed", "TST harbor notice (4 Mar 2026)"], ["filed", "TST harbor notice (4 Mar 2026, 15:40 UTC)"]]);
});

test("two notices that differ only in a link elsewhere or in an attached file are two stories", async () => {
  const file = (name) => ({ type: 'multipart/mixed; boundary="b"', body: `--b\n\nPlease see the attached file.\n--b\nContent-Type: application/pdf; name="${name}"\nContent-Disposition: attachment; filename="${name}"\n\nTST\n--b--\n` });
  const link = (n) => ({ body: `A new outage report is available: https://reports.example.net/outage/${n}` });
  for (const [a, b] of [[link(7), link(8)], [file("north.pdf"), file("south.pdf")]]) for (const minutes of [0, 60]) {
    const env = mailEnv(), send = (mail, m) => arrive(env, { ...mail, head: { Subject: "TST: new outage report posted", Date: new Date(NOW + m * MINUTE).toUTCString() } }, { now: NOW + m * MINUTE });
    const [first, second] = [await send(a, 0), await send(b, minutes)];
    assert.deepEqual([first.state, second.state, second.title], ["filed", "filed", "TST: new outage report posted (4 Mar 2026)"]);
  }
});

test("a date far in the past, or none: the time of arrival, also when the cron files the mail later", async () => {
  const env = mailEnv(), good = env.POOL;
  env.POOL = down();
  await arrive(env, { head: { Date: "Thu, 1 Jan 1970 00:00:00 +0000" } });
  await arrive(env, { head: { Date: null } });
  env.POOL = good;
  await runTick(env, NOW + DAY);
  assert.deepEqual(items(env).map((i) => i.published), [iso(NOW), iso(NOW)]);
});

test("a mail from a stranger keeps the start of its raw form only, one that waits for a rule put right all of it", async () => {
  const env = mailEnv(), big = { body: "x".repeat(200_000) };
  for (const [mail, opts] of [[big, { to: "other@mail.example.com" }], [{ ...big, auth: FAIL }, {}]]) {
    const row = await arrive(env, mail, opts);
    assert.deepEqual([row.state, row.raw.length, row.cut], ["kept", STRANGER_MAX, 1]);
  }
  const small = await arrive(env, { auth: FAIL });
  assert.deepEqual([small.cut, small.raw.endsWith("open again.\r\n")], [0, true]);
  const accepted = await arrive(env, big);
  assert.deepEqual([accepted.state, accepted.cut, accepted.raw.length > 200_000], ["filed", 0, true]);
  setRule(env, "{");
  assert.ok((await arrive(env, big)).raw.length > 200_000);
});

test("a header that says two things, a mail that came back and the address of the list: kept, kept, and never in the pool", async () => {
  const env = mailEnv();
  assert.deepEqual([await arrive(env, { head: { Subject: ["Another", "Genuine"] } }), await arrive(env, { type: "multipart/report; boundary=b", body: "--b\n\nA text by anybody https://www.example.org/any\n--b--" }, { from: "" }),
    await arrive(env, {}, { from: '"a);dkim=pass header.d=lists.example.org ("@evil.example.net' })].map((r) => [r.state, r.reason]), [["kept", "field_twice"], ["kept", "bounce"], ["kept", "no_verdict"]]);
  assert.deepEqual(env.POOL.log, []);
  await arrive(env, { head: { Subject: `News for ${LIST}` }, body: `Hello ${LIST}. The crane is open.\nThis email was sent to ${LIST}.` });
  assert.doesNotMatch(JSON.stringify(items(env)), /mail\.example\.com/);
});

test("the pool is down: the mail waits, the pauses grow, and the cron files it once", async () => {
  const env = mailEnv(), good = env.POOL;
  env.POOL = down();
  const row = await arrive(env);
  assert.deepEqual([row.state, row.reason, row.next_at], ["waiting", "pool", iso(NOW + 2 * MINUTE)]);
  await runTick(env, NOW + MINUTE);
  assert.equal(mails(env)[0].tries, 0, "not due yet");
  const gaps = [];
  for (let at = NOW + 2 * MINUTE; gaps.length < 7;) {
    await runTick(env, at);
    const next = Date.parse(mails(env)[0].next_at);
    gaps.push((next - at) / MINUTE);
    at = next;
  }
  assert.deepEqual(gaps, [2, 5, 10, 20, 30, 30, 30]);
  env.POOL = good;
  const later = NOW + DAY, { lines } = await runTick(env, later);
  assert.deepEqual([mails(env)[0].state, mails(env)[0].next_at, mails(env)[0].reason], ["filed", null, null]);
  assert.deepEqual(items(env).map((i) => [i.first_seen, i.published]), [[iso(later), "2026-03-04T14:30:00.000Z"]]);
  assert.deepEqual(lines, ['mail tick {"filed":1,"emptied":0,"dropped":0}']);
  assert.deepEqual((await runTick(env, later + DAY)).lines, []);
  assert.equal(items(env).length, 1);
});

test("a run cut off after the mail was stored is taken up by the cron", async () => {
  const env = mailEnv();
  await env.DB.prepare(SQL.store).bind(iso(NOW), LIST, "x@lists.example.org", 1, 0, iso(NOW + 2 * MINUTE), mailText()).run();
  await runTick(env, NOW + 3 * MINUTE);
  assert.deepEqual([mails(env)[0].state, items(env).length], ["filed", 1]);
});

test("its own database is down: the error reaches Cloudflare, which tells the sender to try again, and nothing is filed", async () => {
  const env = mailEnv({ DB: down() });
  await assert.rejects(take(messageOf(mailText()), env, { now: NOW }), /made up/);
  assert.deepEqual(env.POOL.log, []);
});

test("a void rule stops its own address only: its mails are kept and judged once it is right", async () => {
  const env = mailEnv(), other = "tst-other@mail.example.com", bad = ["", "{", "null", "[]", JSON.stringify({ ...RULE, from: [] })];
  setRule(env, {}, other);
  for (const text of bad) {
    setRule(env, text);
    const row = await arrive(env);
    assert.deepEqual([row.state, row.reason, row.next_at], ["kept", "bad_rule", iso(NOW + 2 * MINUTE)], text);
    assert.equal(row.lines.filter((l) => l.startsWith("mail rule void: ")).length, 1);
  }
  assert.deepEqual(env.POOL.log, []);
  assert.equal((await arrive(env, {}, { to: other })).state, "filed");
  await runTick(env, NOW + 3 * MINUTE);
  assert.deepEqual([mails(env).map((m) => m.tries), items(env).length], [[1, 1, 1, 1, 1, 0], 1]);
  setRule(env);
  await runTick(env, NOW + 10 * MINUTE);
  assert.deepEqual([mails(env).map((m) => m.state), items(env).length], [Array(6).fill("filed"), 6]);
});

test("judging a mail costs one indexed read of the rules, with a thousand lists and more", async () => {
  const env = mailEnv(), log = [];
  for (let i = 0; i < 1500; i++) setRule(env, {}, `tst-${i}@mail.example.com`);
  env.DB = tap(env.DB, { log });
  assert.equal((await arrive(env, {}, { to: "tst-1499@mail.example.com" })).state, "filed");
  assert.equal(log.filter((sql) => /\brules\b/.test(sql)).length, 1);
  assert.match(JSON.stringify(env.DB.rows(`EXPLAIN QUERY PLAN ${SQL.rule}`, LIST)), /SEARCH rules USING PRIMARY KEY/);
});

test("before the table of rules is there, a mail waits and is not lost", async () => {
  const env = mailEnv();
  env.DB.exec("ALTER TABLE rules RENAME TO later");
  assert.equal((await arrive(env)).state, "waiting");
  env.DB.exec("ALTER TABLE later RENAME TO rules");
  await runTick(env, NOW + 3 * MINUTE);
  assert.equal(items(env).length, 1);
});

test("a rule is read strictly: anything that is not exactly one is void, and the complaint names no value", () => {
  const read = (over, to = LIST) => readRule(to, JSON.stringify({ ...RULE, ...over }));
  assert.equal(read().rule.to, LIST);
  for (const to of ["Upper@example.com", "a@b@example.com", "nobody", ""]) assert.deepEqual(read({}, to), { problem: "address" });
  const route = (r) => ({ routes: [{ source_key: KEY, ...r }] }), notice = (n) => route({ notice: { ...RULE.routes[1].notice, ...n } });
  const wrong = { rule: [{ extra: 1 }], id: [{ id: "" }, { id: 5 }, { id: undefined }], kind: [{ kind: "other" }, { kind: undefined }],
    "from": [{ from: [] }, { from: "lists.example.org" }, { from: ["org"] }, { from: ["*.example.org"] }, { from: [null] }, { from: undefined }],
    "link_hosts": [{ link_hosts: ["https://www.example.org"] }, { link_hosts: undefined }],
    "fallback_url": [{ fallback_url: "http://www.example.org/" }, { fallback_url: "https://www.example.org/#x" }, { fallback_url: undefined }],
    "routes": [{ routes: [] }, { routes: undefined }], "route 1": [route({ sourcekey: "x" }), { routes: [null] }],
    "route 1 source_key": [route({ source_key: "edgar_1" }), route({ source_key: undefined })], "route 1 match": [route({ match: "(" }), route({ match: "" }), route({ match: null })],
    "route 1 notice pattern": [notice({ pattern: "TST" }), notice({ pattern: "(a)(b)" }), notice({ pattern: "(" })],
    "route 1 notice url": [notice({ url: "https://www.example.org/n" }), notice({ url: "https://{number}.example.org/" }), notice({ url: "http://www.example.org/{number}" })], "route 1 notice": [route({ notice: null })] };
  for (const [problem, list] of Object.entries(wrong)) for (const over of list) assert.deepEqual(read(over), { problem }, JSON.stringify(over));
});

test("a mail that asks to confirm is kept, whole, for the operator, and a notice that looks like one is filed", async () => {
  const env = mailEnv(), link = "https://lists.example.org/confirm/abc123";
  const ask = { head: { Subject: "Please confirm your request" }, body: `Mailing list subscription confirmation notice for mailing list TST-L\n\nTo confirm that you want to be added to this mailing list, open this link:\n${link}\n` };
  const row = await arrive(env, ask);
  assert.deepEqual([row.state, row.reason, row.next_at], ["kept", "confirm", null]);
  assert.ok(row.body.includes(link));
  assert.deepEqual(env.POOL.log, []);
  const notice = await arrive(env, { ...ask, head: { Subject: "Bulletin 2026-117 Please confirm your subscription to survey data" } });
  assert.equal(notice.state, "filed", "it has a notice number");
  assert.ok(!items(env)[0].body.includes("confirm/abc123"), "the link stays here");
  const unusual = await arrive(env, { head: { Subject: "Welcome" }, body: `Please confirm your subscription: ${link}` });
  assert.deepEqual([unusual.state, items(env).pop().body, unusual.body.includes(link)], ["filed", "Please confirm your subscription:", true], "filed without its link, which the operator finds here");
  assert.equal((await arrive(env, { head: { Subject: "Confirmation of Survey Results" }, body: "Results are confirmed.\n\nTo unsubscribe: https://lists.example.org/unsubscribe/1" })).state, "filed");
  assert.equal(items(env).pop().body, "Results are confirmed.");
});

test("a mail too big for a row is cut, noted, and still a story", async () => {
  const env = mailEnv(), size = (r) => ["raw", "body", "title", "subject", "header_from", "message_id", "list_id", "auth", "rcpt"].reduce((n, k) => n + Buffer.byteLength(String(r[k] ?? "")), 0);
  const boundary = "multipart/mixed; boundary=zz", story = "--zz\nContent-Type: text/plain\n\nThe story.\n--zz\nContent-Type: application/pdf\n\n";
  const ascii = await arrive(env, { type: boundary, body: story + "QUJD".repeat(700_000) });
  assert.deepEqual([ascii.state, ascii.cut, ascii.raw.length], ["filed", 1, RAW_MAX - 1]);
  assert.equal(items(env)[0].body, "The story.");
  const high = await arrive(env, { body: "é€".repeat(600_000) });
  assert.deepEqual([high.state, high.cut], ["filed", 1]);
  for (const r of [ascii, high]) assert.ok(size(r) < 2_000_000, String(size(r)));
  assert.equal(items(env)[1].body.length, 20_000);
  assert.ok(ascii.size > 2_800_000);
  const zero = new TextEncoder().encode(mailText({ body: "a\0b" }));
  assert.deepEqual([(await arrive(env, zero)).state, items(env)[2].body], ["filed", "a b"]);
});

test("clean-up: text gone after 30 days, the row after 180, in small steps, and never the text of a mail that waits", async () => {
  const env = mailEnv(), add = (days, state, next = null) => env.DB.db.prepare("INSERT INTO mails (received_at, rcpt, envelope_from, state, next_at, raw, body) VALUES (?, 'r', 'f', ?, ?, 'raw', 'body')").run(iso(NOW - days * DAY), state, next);
  for (let i = 0; i < 60; i++) add(31, "filed");
  for (let i = 0; i < 60; i++) add(181, "kept");
  add(29, "filed");
  add(40, "waiting", iso(NOW + DAY));
  const left = () => { const r = mails(env); return [r.length, r.filter((x) => x.raw !== null).length]; };
  const { lines } = await runTick(env, NOW);
  assert.deepEqual([left(), lines], [[72, 22], ['mail tick {"emptied":50,"dropped":50}']]);
  await runTick(env, NOW); await runTick(env, NOW);
  assert.deepEqual(left(), [62, 2]);
  // Its raw form is gone, so it cannot be judged again: no try, and no error each half hour.
  env.DB.exec(`UPDATE mails SET next_at = '${iso(NOW - MINUTE)}' WHERE raw IS NULL`);
  assert.deepEqual([(await runTick(env, NOW)).lines, mails(env).some((m) => m.tries)], [[], false]);
  assert.deepEqual(mails(env).filter((x) => x.raw !== null).map((x) => x.state).sort(), ["filed", "waiting"]);
  for (const sql of [SQL.due, SQL.empty, SQL.drop]) assert.match(JSON.stringify(env.DB.rows(`EXPLAIN QUERY PLAN ${sql}`, iso(NOW), 5)), /USING (?:COVERING )?INDEX mails_/, "never the whole table");
});

test("the pool is sent one INSERT into items and one SELECT of the same row, and nothing else", async () => {
  assert.deepEqual(POOL_SQL, {
    file: "INSERT OR IGNORE INTO items (source_key, url, title, published, category, first_seen, notified, body)\n  VALUES (?1, ?2, ?3, ?4, NULL, ?5, 0, ?6)",
    same: "SELECT id FROM items WHERE source_key = ?1 AND url = ?2" });
  const src = new URL("../mail/src/", import.meta.url), code = readdirSync(src).map((f) => readFileSync(new URL(f, src), "utf8").replace(/^\s*\/\/.*$/gm, "")).join("\n");
  assert.equal((code.match(/POOL\b(?!_)/g) ?? []).length, 1, "the binding is handed to one function");
  assert.deepEqual([...code.matchAll(/pool\.prepare\((.*?)\)/g)].map((m) => m[1]), ["POOL_SQL.file", "POOL_SQL.same"]);
  assert.doesNotMatch(code, /\bfetch\((?!\))|setReject\(|\.forward\(|\.reply\(|\bimport\(|\beval\b/);
  const env = mailEnv(), one = { head: { Subject: "Bulletin 2026-117" } };
  await arrive(env, one); await arrive(env, one); await arrive(env, { head: { Subject: "Bulletin 2026-117 again" } }); await arrive(env);
  assert.deepEqual([...new Set(env.POOL.log)].sort(), Object.values(POOL_SQL).sort());
});

test("log lines hold words and counts, never an address, a subject or a text", async () => {
  const env = mailEnv(), secret = { head: { Subject: "Hidden subject" }, body: "Hidden text" }, lines = [];
  lines.push(...(await arrive(env, secret)).lines, ...(await arrive(env, { ...secret, auth: FAIL })).lines);
  lines.push(...(await arrive({ ...env, POOL: down() }, secret)).lines, ...(setRule(env, '{"id":"hidden@example.com"}'), await arrive(env, secret)).lines, ...(await runTick(env, NOW + DAY)).lines);
  assert.ok(lines.length >= 6);
  assert.deepEqual(lines[0], 'mail {"state":"filed","reason":null,"cut":false}');
  assert.doesNotMatch(lines.join("\n"), /hidden|@|example/i);
});

test("end to end: a mail that came in is handed by zenith-feed to the copy that follows its source, and to no other", async () => {
  const feed = feedEnv(), env = mailEnv({ POOL: tap(feed.POOL) }), now = Date.now();
  subscribe(feed, "a00", KEY, { start_at: iso(now - DAY), subscribed_at: iso(now - DAY) });
  subscribe(feed, "a99", BRIDGE_KEY);
  await arrive(env, { head: { Subject: "[TST-L] Bulletin 2026-117: crane open", Date: new Date(now - 60 * MINUTE).toUTCString() } }, { now: now - 20 * MINUTE });
  const ask = async (copy) => (await quiet(() => pull(feed, { copy }, { token: TOKENS[copy], positions: {} }))).out.rows;
  const [row, ...more] = await ask("a00");
  assert.deepEqual([row.source_key, row.url.split("#")[0], row.title, row.body, more.length], [KEY, "https://www.example.org/bulletins/2026-117", "[TST-L] Bulletin 2026-117: crane open", "The TST harbor crane is open again.", 0]);
  assert.deepEqual(await ask("a99"), []);
});

test("the stand-in pool and the real one take the same row", async () => {
  const { POOL_SQL: STUB } = await import("./stubs/pool.js");
  for (const sql of [STUB, undefined]) {
    const env = mailEnv({ POOL: tap(poolDb(sql)) });
    assert.equal((await arrive(env)).state, "filed");
  }
});
