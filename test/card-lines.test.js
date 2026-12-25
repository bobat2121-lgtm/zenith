// The lines pass over the API (worker/src/card-lines.js, migration 0064): what is due and in which order, what a claim
// prints and stores, the check on submit and its one rewrite, the switch, the counts and the pages' one read. Made-up
// rows only; the ticker is picked from covered.json at run time.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { hookJsonImports, FakeD1, zenithDb, TOKENS, request } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const L = await import("../worker/src/card-lines.js");
const { addLines } = await import("../worker/src/current-lines.js");
const { cardLinesMode, cardWatchOn } = await import("../worker/src/view-switches.js");
const { sizeLine } = await import("../worker/src/size-line.js");
const COV = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [T1, T2] = COV.tickers;

const HOUR = 3_600_000, DAY = 24 * HOUR;
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const newEnv = (over = {}) => ({ DB: zenithDb(), ...TOKENS, CARD_LINES: "write", ...over });
const call = (env, method, path, body, role = "grader") => request(worker, env, method, path, { role, body });
const claim = async (env, body = {}) => (await call(env, "POST", "/v1/lines/claim", body)).body;
const submit = async (env, claim_id, lines) => (await call(env, "POST", "/v1/lines", { claim_id, lines })).body;
const lines = (env) => env.DB.rows("SELECT * FROM card_lines ORDER BY kind, item_id, ticker").map((r) => ({ ...r }));
const NEWS = "The order is worth $4.5 million and runs 18 months from March 2027. The buyer can cancel it at any time, and pays a third of it up front. "
  + "A second plant opens in Ohio in 2027 with 120 jobs, and the first one closes. The company did this work for nine other buyers before.";
const HEAD = "Synthetic maker wins a coast guard order.";
const GOOD = "Worth $4.5M over 18 months. The buyer can cancel it, and pays a third up front.", DATED = "Deliveries start March 2027";

let n = 0;
function addItem(env, { kind = "coverage", score = 80, band = "digest", entity = "Synthetic Works", ticker = T1, grade = true, ...over } = {}) {
  const aux = kind === "aux", table = aux ? "aux_items" : "items", grades = aux ? "aux_grades" : "grades";
  const row = { nm_rowid: ++n, source_key: "syn_feed", url: `https://example.com/n/${n}`, title: `Synthetic story ${n}`, published: iso(2 * HOUR), nm_first_seen: iso(HOUR), ingested_at: iso(),
    state: grade ? "graded" : "pending", headline: grade ? HEAD : null, headline_tag: grade ? "News" : null, excerpt: null, excerpt_status: null,
    ...(aux ? { entity_key: "syn", entity_name: entity, status: "private" } : { ticker, nm_notified: 0 }), ...over };
  const cols = Object.keys(row);
  const id = Number(env.DB.db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...Object.values(row)).lastInsertRowid);
  if (grade) env.DB.db.prepare(`UPDATE ${table} SET grade_id = ? WHERE id = ?`).run(addGrade(env, id, { kind, score, band, entity, ticker }), id);
  return id;
}
function addGrade(env, id, { kind = "coverage", score = 80, band = "digest", entity, ticker = T1, dup = null, run = "run-1" }) {
  const s = kind === "aux"
    ? env.DB.db.prepare("INSERT INTO aux_grades (item_id, run_id, entity, score, band, why, reads_through, flags, read_source, graded_at, dup_of) VALUES (?, ?, ?, ?, ?, 'Today''s why.', '[]', '[]', 1, ?, ?)").run(id, run, entity, score, band, iso(), dup)
    : env.DB.db.prepare("INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, flags, read_source, graded_at, dup_of) VALUES (?, ?, ?, 'r', 'm', ?, ?, 'Today''s why.', '[]', 1, ?, ?)").run(id, ticker, run, score, band, iso(), dup == null ? null : String(dup));
  return Number(s.lastInsertRowid);
}
function addDoc(env, id, body, { kind = "coverage", source_kind = "page", parts = {} } = {}) {
  env.DB.db.prepare(`INSERT INTO doc_texts (universe_id, pipeline, item_id, source_kind, status, fetched_at, sha, full_chars, chars, bytes, truncated, parts_json, body) VALUES ('u1', ?, ?, ?, 'ok', ?, ?, ?, ?, ?, 0, ?, ?)`)
    .run(kind, id, source_kind, iso(), String(++n).padStart(64, "0"), body.length, body.length, Buffer.byteLength(body), JSON.stringify(parts), body);
}

test("migration 0064 only adds: one table with two indexes, and the CHECKs refuse a row that contradicts itself", () => {
  const DIR = new URL("../worker/migrations/", import.meta.url), FILE = "0064_card_lines.sql";
  const d = new FakeD1();
  for (const f of readdirSync(DIR).filter((f) => f.endsWith(".sql") && f < FILE).sort()) d.exec(readFileSync(new URL(f, DIR), "utf8"));
  const objects = () => d.rows("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").map((r) => ({ ...r }));
  const was = objects(), sql = readFileSync(new URL(FILE, DIR), "utf8");
  d.exec(sql);
  assert.deepEqual(objects().filter((x) => !was.some((y) => y.name === x.name)).map((x) => `${x.type} ${x.name}`), ["index card_lines_claim", "index card_lines_state", "table card_lines"]);
  assert.deepEqual(objects().filter((x) => was.some((y) => y.name === x.name)), was);
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ""), /\b(DROP|REPLACE|DELETE|UPDATE|ALTER|RENAME)\b/i);
  const put = (over) => {
    const r = { kind: "coverage", item_id: 1, ticker: "TST", headline: "H", state: "line", line: "L", watch: null, source: "text", claim_id: "c", claimed_until: "u", written_at: "w", ...over };
    d.db.prepare(`INSERT INTO card_lines (${Object.keys(r).join(", ")}) VALUES (${Object.keys(r).map(() => "?").join(", ")})`).run(...Object.values(r));
  };
  put({});
  for (const over of [{ line: null }, { line: "x".repeat(201) }, { source: null }, { source: "web" }, { state: "refused" }, { state: "shown" }, { written_at: null }, { kind: "aux" }, { watch: "x".repeat(71) }, { state: "claimed", line: null, source: null }]) {
    assert.throws(() => put({ item_id: 2, ...over }), /CHECK constraint/, JSON.stringify(over));
  }
  put({ item_id: 2, state: "claimed", line: null, source: null, written_at: null });
  put({ item_id: 3, kind: "aux", ticker: "" });
});

test("the switches: only write and on count, and off answers off with no statement on every route", async () => {
  for (const v of [undefined, "", "off", "yes", "1"]) assert.equal(cardLinesMode({ CARD_LINES: v }), "off");
  assert.deepEqual([cardLinesMode({ CARD_LINES: " Write " }), cardLinesMode({ CARD_LINES: "ON" }), cardWatchOn({}), cardWatchOn({ CARD_WATCH: "on" })], ["write", "on", false, true]);
  const env = { ...TOKENS, DB: { prepare(s) { throw new Error(`a statement ran: ${s}`); } } };
  assert.deepEqual(await claim(env), { mode: "off", items: [] });
  assert.deepEqual(await submit(env, "c", [{ kind: "coverage", item_id: 1, line: GOOD }]), { mode: "off", accepted: 0, rejected: [], results: [] });
  assert.deepEqual((await call(env, "GET", "/v1/admin/lines", undefined, "admin")).body, { mode: "off" });
  for (const v of ["off", "write"]) assert.deepEqual(await addLines({ ...env, CARD_LINES: v }, [{ item_id: 1, ticker: T1 }], "coverage"), [{ item_id: 1, ticker: T1 }]);
});

test("due: shown cards of 40 or more from the last 7 days with a headline, newest day first and the highest score first in it", async () => {
  const env = newEnv();
  const at = (days, hour) => `${iso(days * DAY).slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const a = addItem(env, { score: 45, nm_first_seen: at(1, 20) }), b = addItem(env, { score: 90, nm_first_seen: at(1, 3) });
  const c = addItem(env, { kind: "aux", score: 70, nm_first_seen: at(1, 9) }), d = addItem(env, { score: 95, nm_first_seen: at(3, 9) });
  for (const over of [{ score: 39 }, { nm_first_seen: iso(8 * DAY) }, { headline: null }, { score: null, band: "duplicate" }, { ticker: "ZZZZ" }, { source_key: "syn_muted" }, { state: "skipped" },
    { kind: "aux", score: null, band: "duplicate" }, { kind: "aux", source_key: "syn_muted" }, { kind: "aux", band: "covered" }]) addItem(env, over);
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, updated_at) VALUES ('syn_muted', 'mute', ?)").run(iso());
  // The same item graded for a second covered name in the same run is a card of its own; an older run's is not.
  addGrade(env, b, { ticker: T2, score: 60 });
  addGrade(env, a, { ticker: T2, score: 99, run: "run-0" });
  const r = await claim(env);
  assert.deepEqual(r.items.map((i) => [i.kind, i.item_id, i.ticker ?? i.entity]), [["coverage", b, T1], ["aux", c, "Synthetic Works"], ["coverage", b, T2], ["coverage", a, T1], ["coverage", d, T1]]);
  assert.equal(r.remaining, 0);
  assert.deepEqual((await claim(env)).items, [], "claimed items are leased");
});

test("live news first: no claim while a live item waits, unless the run is done with live news", async () => {
  const env = newEnv();
  addItem(env);
  const live = addItem(env, { grade: false });
  assert.deepEqual(await claim(env), { mode: "write", items: [], reason: "live_coverage" });
  env.DB.db.prepare("UPDATE items SET state = 'skipped' WHERE id = ?").run(live);
  addItem(env, { kind: "aux", grade: false });
  assert.equal((await claim(env)).reason, "live_aux");
  // Each kind on its own: being done with coverage does not hide auxiliary news that waits.
  env.DB.db.prepare("UPDATE items SET state = 'pending' WHERE id = ?").run(live);
  for (const [after_live, reason] of [[["live_coverage"], "live_aux"], [["live_aux"], "live_coverage"], [true, "live_coverage"]]) assert.equal((await claim(env, { after_live })).reason, reason);
  assert.equal(lines(env).length, 0);
  assert.equal((await claim(env, { after_live: ["live_coverage", "live_aux"] })).items.length, 1);
});

test("a claim prints each item's sources and stores them for the check", async () => {
  const env = newEnv();
  const withDoc = addItem(env, { published: "2026-03-02" });
  addDoc(env, withDoc, `Home\nAbout\nProducts\nCareers\nSearch\nLog in\n${NEWS}`);
  const excerpt = addItem(env, { excerpt: NEWS, excerpt_status: "ok" });
  const teaser = addItem(env, { excerpt: NEWS, excerpt_status: "feed_summary" });
  const none = addItem(env, { excerpt_status: "http_403" });
  const aux = addItem(env, { kind: "aux", page_excerpt: NEWS, page_status: "ok" });
  const by = new Map((await claim(env)).items.map((i) => [`${i.kind}${i.item_id}`, i]));
  const one = by.get(`coverage${withDoc}`);
  assert.deepEqual(Object.keys(one), ["kind", "item_id", "ticker", "headline", "tag", "score", "first_seen", "published", "why", "size", "text"]);
  assert.deepEqual(one.text, { from: "text", body: NEWS, cut: false });
  assert.deepEqual([one.why, one.published, one.size], ["Today's why.", "2026-03-02", sizeLine(T1)]);
  assert.deepEqual(by.get(`coverage${excerpt}`).text, { from: "text", body: NEWS, cut: true });
  assert.equal(by.get(`coverage${teaser}`).text.from, "summary");
  assert.deepEqual([by.get(`coverage${none}`).text, by.get(`coverage${none}`).size], [null, sizeLine(T1)], "the size is there with no text too");
  assert.deepEqual([by.get(`aux${aux}`).text.from, by.get(`aux${aux}`).size], ["text", null], "an auxiliary item has no size line");
  const stored = JSON.parse(lines(env).find((r) => r.item_id === withDoc && r.kind === "coverage").printed_json);
  assert.deepEqual([stored.text, stored.from, stored.cut, stored.size], [NEWS, "text", false, sizeLine(T1)]);
});

test("the text of one claim is bounded: what does not fit stays due", async () => {
  const env = newEnv();
  const long = "Every sentence of this page says one more thing about the plant. ".repeat(200);
  for (let k = 0; k < 12; k++) addDoc(env, addItem(env), long);
  const r = await claim(env);
  assert.ok(r.items.reduce((s, i) => s + i.text.body.length, 0) <= L.CLAIM_CHARS);
  assert.equal(r.items.length + r.trimmed, 12);
  assert.equal(r.remaining, r.trimmed);
  assert.equal((await claim(env)).items.length, r.trimmed);
});

test("same story: an item without text gets a copy's, filings first; never across names, titles or more than two days", async () => {
  for (const kind of ["coverage", "aux"]) {
    const env = newEnv();
    const bare = addItem(env, { kind });
    const copy = (over, dup = bare) => {
      const id = addItem(env, { kind, grade: false, state: "graded", ...over });
      env.DB.db.prepare(`UPDATE ${kind === "aux" ? "aux_items" : "items"} SET grade_id = ? WHERE id = ?`).run(addGrade(env, id, { kind, score: null, band: "duplicate", entity: "Synthetic Works", dup }), id);
      addDoc(env, id, `${NEWS} From row ${id}.`, { kind });
      return id;
    };
    copy({ nm_first_seen: iso(3 * DAY) });
    if (kind === "coverage") copy({ ticker: T2 });
    const article = copy({ nm_first_seen: iso(5 * HOUR) });
    const read = async () => { env.DB.db.exec("DELETE FROM card_lines"); return (await claim(env)).items.find((i) => i.item_id === bare).text; };
    assert.deepEqual([(await read()).from, (await read()).item_id], ["story", article], kind);
    if (kind === "aux") {
      // A copy filed under another name is that name's news, however it was matched.
      const env3 = newEnv(), mine = addItem(env3, { kind }), theirs = addItem(env3, { kind, entity: "Other Robotics", story_of: mine, grade: false, state: "graded" });
      env3.DB.db.prepare("UPDATE aux_items SET grade_id = ? WHERE id = ?").run(addGrade(env3, theirs, { kind, score: null, band: "duplicate", entity: "Other Robotics", dup: mine }), theirs);
      addDoc(env3, theirs, NEWS, { kind });
      assert.equal((await claim(env3)).items.find((i) => i.item_id === mine).text, null);
    }
    const filing = copy({ url: "https://www.sec.gov/Archives/edgar/data/1/1.htm", nm_first_seen: iso(2 * HOUR) });
    assert.equal((await read()).item_id, filing, kind);
    // A story key: the same key and, for a title key, the same title.
    const env2 = newEnv();
    const x = addItem(env2, { kind, story_key: "t:abc", title: "Synthetic plant opens" });
    const y = addItem(env2, { kind, story_key: "t:abc", title: "Synthetic plant opens!!" });
    addDoc(env2, y, NEWS, { kind });
    assert.equal((await claim(env2)).items.find((i) => i.item_id === x).text, null, `${kind}: another title`);
    env2.DB.db.exec("DELETE FROM card_lines");
    env2.DB.db.prepare(`UPDATE ${kind === "aux" ? "aux_items" : "items"} SET title = 'Synthetic plant opens' WHERE id = ?`).run(y);
    assert.equal((await claim(env2)).items.find((i) => i.item_id === x).text.item_id, y, kind);
  }
});

test("submit: a good line is stored, the two answers are states, a refused line has one rewrite, and grades and headlines never change", async () => {
  const env = newEnv();
  const [good, more, none, bad] = [0, 1, 2, 3].map(() => addItem(env));
  for (const id of [good, more, bad]) addDoc(env, id, NEWS);
  const was = JSON.stringify([env.DB.rows("SELECT * FROM items"), env.DB.rows("SELECT * FROM grades")]);
  const c = await claim(env);
  const line = (item_id, text, extra = {}) => ({ kind: "coverage", item_id, ticker: T1, line: text, ...extra });
  const file = [line(good, `  ${GOOD} `, { watch: `Watch: ${DATED}` }), line(more, "nothing more in the text"), line(none, "No text on file."), line(bad, "Worth $9.9M over 18 months.")];
  const r = await submit(env, c.claim_id, file);
  assert.equal(r.accepted, 3);
  assert.deepEqual(r.results.map((x) => [x.item_id, x.state]), [[good, "line"], [more, "nothing"], [none, "no_text"]]);
  assert.deepEqual(r.rejected.map((x) => [x.item_id, x.ticker, x.final]), [[bad, T1, false]]);
  assert.match(r.rejected[0].error, /^\$9\.9 million is not in the printed sources.*Rewrite it once$/);
  const row = (id) => lines(env).find((x) => x.item_id === id);
  assert.deepEqual([row(good).line, row(good).watch, row(good).source, row(good).printed_json], [GOOD, DATED, "text", null]);
  assert.deepEqual([row(bad).state, row(bad).tries, row(bad).line], ["claimed", 1, null]);
  // The same file with the bad line fixed: what was accepted is accepted again, and nothing else is written.
  const again = await submit(env, c.claim_id, [...file.slice(0, 3), line(bad, "Worth $8.8M over 18 months.")]);
  assert.equal(again.accepted, 3);
  assert.deepEqual([again.rejected[0].final, row(bad).state, row(bad).printed_json], [true, "refused", null]);
  assert.match(again.rejected[0].error, /keeps today's line/);
  assert.equal((await submit(env, c.claim_id, [line(bad, GOOD)])).rejected[0].final, true, "a refused line is closed");
  assert.equal((await submit(env, c.claim_id, [line(good, "Another line.")])).rejected[0].final, true);
  assert.deepEqual((await claim(env)).items, [], "a settled card is not due again");
  assert.equal(JSON.stringify([env.DB.rows("SELECT * FROM items"), env.DB.rows("SELECT * FROM grades")]), was);
  const counts = (await call(env, "GET", "/v1/admin/lines", undefined, "admin")).body;
  assert.deepEqual({ ...counts, last_write: typeof counts.last_write }, { mode: "write", watch: false, due: 0, claimed: 0, accepted: 1, nothing_more: 1, no_text: 1, refused: 1, last_write: "string" });
});

test("submit: a next step that is empty is none, and a line sent again unchanged gets its answer again at no cost", async () => {
  const env = newEnv();
  const ids = [0, 1, 2, 3].map(() => addItem(env));
  for (const id of ids) addDoc(env, id, NEWS);
  const c = await claim(env), line = (item_id, text, watch) => ({ kind: "coverage", item_id, ticker: T1, line: text, watch });
  const row = (id) => lines(env).find((x) => x.item_id === id);
  const r = await submit(env, c.claim_id, [line(ids[0], GOOD, "Watch:"), line(ids[1], GOOD, "  "), line(ids[2], GOOD, null)]);
  assert.equal(r.accepted, 3);
  for (const id of ids.slice(0, 3)) assert.deepEqual([row(id).state, row(id).watch], ["line", null]);
  // The answer to a refused line was lost: the same file again is no second try. A new wording is.
  const bad = [line(ids[3], "Worth $9.9M.")];
  for (let k = 0; k < 3; k++) {
    const again = await submit(env, c.claim_id, bad);
    assert.deepEqual([again.rejected[0].final, row(ids[3]).tries, row(ids[3]).state], [false, 1, "claimed"], `time ${k + 1}`);
    assert.match(again.rejected[0].error, /\$9\.9 million is not in the printed sources.*Rewrite it once$/);
  }
  assert.equal((await submit(env, c.claim_id, [line(ids[3], GOOD)])).accepted, 1);
});

test("submit: a line that repeats the date of its dated line is refused, and the same line without that dated line is a new answer", async () => {
  const env = newEnv(), id = addItem(env);
  addDoc(env, id, NEWS);
  const c = await claim(env), send = async (line, watch) => submit(env, c.claim_id, [{ kind: "coverage", item_id: id, ticker: T1, line, watch }]);
  const both = "Worth $4.5M over 18 months from Mar. 2027.", row = () => lines(env)[0];
  for (let k = 0; k < 2; k++) assert.match((await send(both, DATED)).rejected[0].error, /^your dated line already gives mar\. 2027: leave the date out of the line, or send no dated line\. Rewrite it once$/);
  assert.deepEqual([row().state, row().tries], ["claimed", 1]);
  assert.equal((await send(both)).accepted, 1);
  assert.deepEqual([row().line, row().watch], [both, null]);
  // With a refused line both reasons are told, and the second time a refused dated line costs only itself.
  const env2 = newEnv(), id2 = addItem(env2);
  addDoc(env2, id2, `${NEWS} It was signed on March 2, 2020.`);
  const c2 = await claim(env2), send2 = async (line) => submit(env2, c2.claim_id, [{ kind: "coverage", item_id: id2, ticker: T1, line, watch: "Signed March 2, 2020" }]);
  assert.match((await send2("Worth $9.9M, signed March 2, 2020.")).rejected[0].error, /\$9\.9 million.*; and its dated line: march 2, 2020 is not still to come.*Rewrite it once$/);
  assert.match((await send2("Worth $4.5M, signed March 2, 2020.")).results[0].watch_left_out, /not still to come/);
});

test("submit: a good line whose dated line is refused comes back once, and is never lost for it", async () => {
  const setup = async () => {
    const env = newEnv(), id = addItem(env);
    addDoc(env, id, `${NEWS} The order was signed in March 2026.`);
    const c = await claim(env), row = () => lines(env)[0];
    return { row, send: async (line, watch) => submit(env, c.claim_id, [{ kind: "coverage", item_id: id, ticker: T1, line, watch }]) };
  };
  const BAD = "Deliveries start May 2031", WHY = /^the line is good, but not its dated line: may 2031 is not in the printed sources\. Put the dated line right, or send none and keep the date in the line\. Rewrite it once$/;
  for (const [line, watch, want] of [[GOOD, DATED, [GOOD, DATED]], ["Worth $4.5M over 18 months from March 2027.", undefined, ["Worth $4.5M over 18 months from March 2027.", null]], [GOOD, "Deliveries start June 2031", [GOOD, null]], ["Worth $9.9M from March 2027.", undefined, [GOOD, null]]]) {
    const { row, send } = await setup();
    for (let k = 0; k < 2; k++) { const r = await send(GOOD, BAD); assert.match(r.rejected[0].error, WHY); assert.deepEqual([r.accepted, r.rejected[0].final, row().state, row().tries], [0, false, "claimed", 1]); }
    const r = await send(line, watch);
    assert.deepEqual([r.accepted, r.results[0].state, row().state, row().line, row().watch, row().source, row().printed_json], [1, "line", "line", ...want, "text", null]);
    assert.equal(Boolean(r.results[0].watch_left_out), want[0] === GOOD && want[1] === null);
  }
});

test("submit: an answer with words added is no line, and is refused", async () => {
  const env = newEnv(), id = addItem(env);
  const c = await claim(env), send = async (text) => submit(env, c.claim_id, [{ kind: "coverage", item_id: id, ticker: T1, line: text }]);
  assert.match((await send("No text on file; only the title.")).rejected[0].error, /send that answer alone/);
  assert.equal((await send("No text on file!")).results[0].state, "no_text");
});

test("submit: malformed and foreign entries are told apart, and a bad dated line counts one try", async () => {
  const env = newEnv();
  const id = addItem(env), other = addItem(env, { kind: "aux" });
  addDoc(env, id, NEWS);
  const c = await claim(env);
  assert.equal((await call(env, "POST", "/v1/lines", { claim_id: c.claim_id })).status, 400);
  assert.equal((await call(env, "POST", "/v1/lines", { lines: [] })).status, 400);
  const r = await submit(env, c.claim_id, [null, { kind: "coverage", item_id: id, ticker: T1 }, { kind: "coverage", item_id: 999, ticker: T1, line: GOOD }, { kind: "coverage", item_id: id, ticker: T2, line: GOOD },
    { kind: "coverage", item_id: id, line: GOOD, watch: "deliveries start May 2031" }, { kind: "coverage", item_id: id, ticker: T1, line: GOOD }]);
  assert.deepEqual(r.rejected.map((x) => /must be an object|not in lines claim|listed twice|not its dated line/.exec(x.error)[0]).sort(), ["listed twice", "must be an object", "must be an object", "not in lines claim", "not in lines claim", "not its dated line"]);
  assert.deepEqual([r.results, lines(env).find((x) => x.kind === "coverage").tries], [[], 1]);
  assert.equal((await submit(env, "another-claim", [{ kind: "aux", item_id: other, line: GOOD }])).accepted, 0);
  // Which sources a line stands on is worked out here, never taken from the writer.
  const env2 = newEnv(), bare = addItem(env2, { published: "2026-03-02" });
  const c2 = await claim(env2);
  assert.equal((await submit(env2, c2.claim_id, [{ kind: "coverage", item_id: bare, ticker: T1, line: "The news is from March 2." }])).accepted, 1);
  assert.equal(lines(env2)[0].source, "dates");
});

test("a new headline makes the card due again, and a lapsed claim too; a line shows only under its own headline", async () => {
  const env = newEnv({ CARD_LINES: "on" });
  const id = addItem(env), aux = addItem(env, { kind: "aux" });
  addDoc(env, id, NEWS); addDoc(env, aux, NEWS, { kind: "aux" });
  const c = await claim(env);
  await submit(env, c.claim_id, [{ kind: "coverage", item_id: id, ticker: T1, line: GOOD, watch: DATED }, { kind: "aux", item_id: aux, line: GOOD }]);
  const now = async (over = {}) => [...await addLines({ ...env, ...over }, [{ item_id: id, ticker: T1 }, { item_id: id, ticker: T2 }], "coverage"), ...await addLines(env, [{ item_id: aux }], "aux")].map((r) => [r.card_line, r.card_watch]);
  assert.deepEqual(await now(), [[GOOD, undefined], [undefined, undefined], [GOOD, undefined]]);
  assert.deepEqual((await now({ CARD_WATCH: "on" }))[0], [GOOD, DATED]);
  const NEXT = "Synthetic maker loses the order.";
  env.DB.db.prepare("UPDATE items SET headline = ? WHERE id = ?").run(NEXT, id);
  assert.deepEqual((await now()).map(([l]) => l), [undefined, undefined, GOOD], "the old line does not fit the new headline");
  const c2 = await claim(env);
  assert.deepEqual(c2.items.map((i) => [i.item_id, i.headline]), [[id, NEXT]]);
  assert.deepEqual((await claim(env)).items, []);
  env.DB.db.prepare("UPDATE card_lines SET claimed_until = ? WHERE claim_id = ?").run(iso(HOUR), c2.claim_id);
  assert.equal((await claim(env)).items.length, 1);
  assert.equal((await submit(env, c2.claim_id, [{ kind: "coverage", item_id: id, ticker: T1, line: GOOD }])).accepted, 0, "the older claim lost the item");
});

test("only the grader and the admin may write lines, only the admin reads the counts", async () => {
  const env = newEnv();
  for (const [method, path, role] of [["POST", "/v1/lines/claim", "app"], ["POST", "/v1/lines", "app"], ["GET", "/v1/admin/lines", "grader"], ["GET", "/v1/admin/lines", "app"]]) {
    assert.equal((await call(env, method, path, method === "POST" ? {} : undefined, role)).status, 403, `${role} ${path}`);
  }
});

test("every new read has an index path", () => {
  const env = newEnv();
  const plan = (sql, ...binds) => env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds).map((r) => r.detail);
  const cases = [
    [L.dueSql("coverage"), ["a", "b", 20], /^SEARCH i USING INDEX idx_items_seen \(nm_first_seen>\?\)/],
    [L.dueCountSql("coverage"), ["a", "b"], /^SEARCH i USING INDEX idx_items_seen \(nm_first_seen>\?\)/],
    [L.dueSql("aux"), ["a", "b", 20], /^SEARCH i USING INDEX aux_items_state \(state=\? AND nm_first_seen>\?\)/],
    [L.dueCountSql("aux"), ["a", "b"], /^SEARCH i USING INDEX aux_items_state \(state=\? AND nm_first_seen>\?\)/],
    [L.storySql("coverage"), ["[1]"], /^SEARCH y USING INDEX idx_items_ticker \(ticker=\? AND nm_first_seen>\? AND nm_first_seen<\?\)/],
    [L.storySql("aux"), ["[1]"], /^SEARCH y USING INDEX aux_items_seen \(nm_first_seen>\? AND nm_first_seen<\?\)/],
    [L.DOCS_SQL, ["aux", "[1]"], /^SEARCH d USING INTEGER PRIMARY KEY/],
    ["SELECT * FROM card_lines WHERE claim_id = ?1", ["c"], /^SEARCH card_lines USING INDEX card_lines_claim/],
    [L.STATES_SQL, [], /^SCAN card_lines USING COVERING INDEX card_lines_state$/],
  ];
  for (const [sql, binds, re] of cases) {
    const got = plan(sql, ...binds);
    assert.ok(got.some((l) => re.test(l)), `${re}\n${got.join("\n")}`);
    for (const l of got) assert.doesNotMatch(l, /^SCAN (?:items|aux_items|grades|aux_grades|doc_texts|i|g|x|y|yg|d|l)\b/, l);
  }
});
