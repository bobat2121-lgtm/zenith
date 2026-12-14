// The enrich pick reads through a state index (idx_items_state on the
// pending/claimed rows), never idx_items_excerpt, and still returns the same
// rows in the same order. Both shapes of the pick are checked: the plain one
// and the ROUTE_NAMED one that also reads recent not_named stubs. Synthetic
// rows only. The test D1 reports no rows_read, so only the plan and the result
// rows are asserted.
import test from "node:test";
import assert from "node:assert/strict";
import { hookJsonImports } from "./helpers/worker-env.js";
import { D1 } from "./helpers/d1.js";

hookJsonImports();
const { enrichPickSql } = await import("../worker/src/excerpt.js");

// The pick text before the unary plus, written out, as main had it inline.
const SEC = "(url LIKE 'https://www.sec.gov/%' OR url LIKE 'https://sec.gov/%' OR url LIKE 'http://www.sec.gov/%')";
const DUE = "(excerpt_next_at IS NULL OR excerpt_next_at <= ?1 OR (?2 = 1 AND COALESCE(excerpt_tries, 0) = 0))";
const STUB = `(state = 'skipped' AND skip_reason = 'not_named' AND nm_first_seen >= ?4
        AND EXISTS (SELECT 1 FROM aux_items a WHERE a.nm_rowid = items.nm_rowid AND a.state IN ('pending','claimed') AND a.excerpt IS NULL))`;
const OLD_PICK = (secOnly, stubs) =>
  `SELECT id, url, title, excerpt_tries, role, excerpt_source, source_key${stubs ? ", nm_rowid, state" : ""} FROM items
      WHERE excerpt_status IS NULL AND ${stubs ? `(state IN ('pending','claimed') OR ${STUB})` : "state IN ('pending','claimed')"} AND ${DUE} AND ${secOnly ? "" : "NOT "}${SEC}
      ORDER BY (admit IS NOT NULL AND released_at IS NULL), nm_first_seen DESC LIMIT ?3`;

const NOW = "2026-11-20T12:00:00.000Z";
const at = (min) => new Date(Date.parse(NOW) + min * 60_000).toISOString();
const SINCE = at(-3 * 24 * 60);
const binds = (stubs, contact = 1, limit = 13) => (stubs ? [NOW, contact, limit, SINCE] : [NOW, contact, limit]);
const SHAPES = [[false, false], [true, false], [false, true], [true, true]]; // [secOnly, stubs]

const plan = (db, sql, stubs) => db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds(stubs)).map((r) => r.detail);

function assertStatePlan(db, label) {
  for (const [secOnly, stubs] of SHAPES) {
    const rows = plan(db, enrichPickSql(secOnly, stubs), stubs);
    const detail = rows.join(" | ");
    const name = `${label} secOnly=${secOnly} stubs=${stubs}: ${detail}`;
    assert.doesNotMatch(detail, /idx_items_excerpt/, name);
    assert.doesNotMatch(detail, /SCAN items\b/, name);
    if (!stubs) {
      assert.match(rows[0], /^SEARCH items USING INDEX idx_items_state \(state=\?\)/, name);
    } else {
      // The OR splits in two index searches: the pending/claimed arm on a
      // state-leading index (idx_items_state and idx_items_skipped both lead
      // with state and cost the same there), the stub arm on idx_items_skipped.
      assert.equal(rows[0], "MULTI-INDEX OR", name);
      assert.ok(rows.some((d) => /^SEARCH items USING INDEX idx_items_(state|skipped) \(state=\?\)$/.test(d)), name);
      assert.ok(rows.some((d) => /^SEARCH items USING INDEX idx_items_skipped \(state=\? AND skip_reason=\? AND nm_first_seen>\?\)/.test(d)), name);
    }
  }
}

let seq = 0;
function insert(db, over = {}) {
  seq += 1;
  const r = {
    url: `https://example.com/news/${seq}`, state: "pending", skip_reason: null, excerpt_status: null, excerpt_next_at: null, excerpt_tries: 0,
    claimed_until: null, admit: null, released_at: null, nm_first_seen: at(-seq), ...over,
  };
  db.db.prepare(
    `INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, nm_notified, ingested_at, state, skip_reason,
       excerpt_status, excerpt_next_at, excerpt_tries, claimed_until, admit, released_at)
     VALUES (?, 'src', 'TST', ?, 'Title', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(seq, r.url, r.nm_first_seen, NOW, r.state, r.skip_reason, r.excerpt_status, r.excerpt_next_at, r.excerpt_tries, r.claimed_until, r.admit, r.released_at);
  return seq; // nm_rowid
}

// The stub's aux twin, waiting without text (or graded, or holding text).
function twin(db, nmRowid, { state = "pending", excerpt = null } = {}) {
  db.db.prepare(
    `INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, nm_first_seen, ingested_at, state, excerpt)
     VALUES (?, 'src', 'tst', 'Example', 'public', ?, 'Title', ?, ?, ?, ?)`,
  ).run(nmRowid, `https://example.com/aux/${nmRowid}`, NOW, NOW, state, excerpt);
}

function seed() {
  const db = new D1();
  // Many skipped rows that were never read: all of them sit in the
  // excerpt_status IS NULL range of idx_items_excerpt.
  for (let i = 0; i < 2500; i++) insert(db, { state: "skipped", skip_reason: i % 2 ? "not_named" : "off_topic", nm_first_seen: at(-10 * 24 * 60 - i) });
  // Graded rows, read and unread.
  for (let i = 0; i < 300; i++) insert(db, { state: "graded", excerpt_status: i % 2 ? "ok" : null, nm_first_seen: at(-20 * 24 * 60 - i) });
  // Pending rows: due, waiting, retried, held, and sec.gov ones.
  insert(db, {});
  insert(db, { excerpt_next_at: at(-30), excerpt_tries: 1 });
  insert(db, { excerpt_next_at: at(30), excerpt_tries: 1 });
  insert(db, { excerpt_next_at: at(30), excerpt_tries: 0 });
  insert(db, { admit: "source_cap" });
  insert(db, { admit: "seed_fresh", released_at: at(-5) });
  insert(db, { url: "https://www.sec.gov/Archives/edgar/data/1/a.htm" });
  insert(db, { url: "https://sec.gov/Archives/edgar/data/1/b.htm", excerpt_next_at: at(60) });
  insert(db, { url: "http://www.sec.gov/Archives/edgar/data/1/c.htm", admit: "vote" });
  // Claimed rows whose claim has expired.
  insert(db, { state: "claimed", claimed_until: at(-10) });
  insert(db, { state: "claimed", claimed_until: at(-20), excerpt_next_at: at(10), excerpt_tries: 1 });
  insert(db, { state: "claimed", claimed_until: at(-30), url: "https://www.sec.gov/Archives/edgar/data/1/d.htm" });
  // Rows already read (a set status) and graded or skipped rows with one.
  insert(db, { excerpt_status: "ok" });
  insert(db, { excerpt_status: "feed_summary", state: "claimed", claimed_until: at(-5) });
  insert(db, { excerpt_status: "pdf", state: "graded" });
  insert(db, { excerpt_status: "skipped_empty", state: "skipped" });
  insert(db, { state: "graded" });
  // Recent not_named stubs: twin waiting without text (picked with stubs on),
  // a sec.gov one, a twin with text, a graded twin, no twin, an old stub, a
  // stub read already, and a recent stub skipped for another reason.
  twin(db, insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-60) }));
  twin(db, insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-70), url: "https://www.sec.gov/Archives/edgar/data/1/e.htm" }));
  twin(db, insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-80) }), { state: "claimed" });
  twin(db, insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-90) }), { excerpt: "Text." });
  twin(db, insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-100) }), { state: "graded" });
  insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-110) });
  twin(db, insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-5 * 24 * 60) }));
  twin(db, insert(db, { state: "skipped", skip_reason: "not_named", nm_first_seen: at(-120), excerpt_status: "ok" }));
  twin(db, insert(db, { state: "skipped", skip_reason: "off_topic", nm_first_seen: at(-130) }));
  return db;
}

test("the new pick text differs from the old one only by the unary plus", () => {
  for (const [secOnly, stubs] of SHAPES) {
    assert.equal(enrichPickSql(secOnly, stubs).replace("+excerpt_status IS NULL", "excerpt_status IS NULL"), OLD_PICK(secOnly, stubs));
    assert.equal(enrichPickSql(secOnly, stubs).split("+excerpt_status").length, 2);
  }
  assert.equal(enrichPickSql(false), enrichPickSql(false, false));
});

test("the old pick took idx_items_excerpt on a fresh database (the case the plus fixes)", () => {
  const db = new D1();
  for (const [secOnly, stubs] of SHAPES) {
    assert.match(plan(db, OLD_PICK(secOnly, stubs), stubs)[0], /idx_items_excerpt/, `secOnly=${secOnly} stubs=${stubs}`);
  }
});

test("EXPLAIN QUERY PLAN of every pick shape uses a state index and never idx_items_excerpt", () => {
  assertStatePlan(new D1(), "migrated, empty");
  const db = seed();
  assertStatePlan(db, "seeded");
  db.exec("ANALYZE");
  assertStatePlan(db, "seeded, analyzed");
});

test("the new and the old pick return the same ids in the same order", () => {
  const db = seed();
  const ids = (sql, stubs, contact, limit) => db.db.prepare(sql).all(...binds(stubs, contact, limit)).map((r) => r.id);
  for (const [secOnly, stubs] of SHAPES) {
    for (const contact of [0, 1]) {
      for (const limit of [1, 3, 13, 100]) {
        const before = ids(OLD_PICK(secOnly, stubs), stubs, contact, limit);
        const after = ids(enrichPickSql(secOnly, stubs), stubs, contact, limit);
        assert.deepEqual(after, before, `secOnly=${secOnly} stubs=${stubs} contact=${contact} limit=${limit}`);
      }
    }
    assert.ok(ids(enrichPickSql(secOnly, stubs), stubs, 1, 100).length > 0, `secOnly=${secOnly} stubs=${stubs} picks something`);
  }
  // The non-SEC arm with a contact address: five due pending or claimed rows
  // (the untried waiting row counts as due when a contact address is set; the
  // pick has no claimed_until term) plus the held one, which comes last
  // (unreleased admits sort after the rest). Skipped rows, read rows and
  // retried rows that are still waiting are never picked.
  const picked = db.db.prepare(enrichPickSql(false)).all(...binds(false, 1, 100));
  assert.equal(picked.length, 6);
  assert.ok(picked.every((r) => !r.url.includes("sec.gov")));
  const held = db.db.prepare("SELECT id FROM items WHERE admit = 'source_cap'").get().id;
  assert.equal(picked.at(-1).id, held);
  // With stubs on, the two recent not_named stubs whose twin waits without
  // text (one pending, one claimed) join the non-SEC arm; the sec.gov stub
  // joins the SEC arm.
  const stubbed = db.db.prepare(enrichPickSql(false, true)).all(...binds(true, 1, 100));
  assert.equal(stubbed.length, 8);
  assert.equal(stubbed.filter((r) => r.state === "skipped").length, 2);
  const secStubs = db.db.prepare(enrichPickSql(true, true)).all(...binds(true, 1, 100)).filter((r) => r.state === "skipped");
  assert.equal(secStubs.length, 1);
});
