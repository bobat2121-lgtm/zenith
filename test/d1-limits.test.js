// The test databases enforce D1's limits (test/helpers/d1-limits.js): a statement
// just over each limit throws, in D1's form and naming the limit, through both D1
// stand-ins and the raw database; the same statement at the limit runs.
import test from "node:test";
import assert from "node:assert/strict";
import { D1_LIMITS, D1Sqlite } from "./helpers/d1-limits.js";
import { D1 } from "./helpers/d1.js";
import { FakeD1, zenithDb, newsDb } from "./helpers/worker-env.js";
import { laneNewsDb } from "./helpers/lane-fixtures.js";

const list = (n, f) => Array.from({ length: n }, (_, k) => f(k)).join(", ");
const like = (bytes) => ["SELECT count(*) AS n FROM t WHERE a LIKE ?1", [`%${"a".repeat(bytes - 2)}%`]];
const glob = (bytes) => ["SELECT count(*) AS n FROM t WHERE a GLOB ?1", [`*${"a".repeat(bytes - 1)}`]];
const params = (n) => [`SELECT count(*) AS n FROM t WHERE a IN (${list(n, () => "?")})`, Array(n).fill("x")];
const args = (n) => [`SELECT max(${list(n, (k) => k)}) AS n`, []];
const sqlBytes = (n) => [`SELECT '${"x".repeat(n - "SELECT '' AS n".length)}' AS n`, []];
const columns = (n) => [`CREATE TABLE wide${n} (${list(n, (k) => `c${k}`)})`, []];
const resultColumns = (n) => [`SELECT ${list(n, (k) => k)}`, []];
const orderTerms = (n) => [`SELECT a FROM t ORDER BY ${list(n, (k) => `a + ${k}`)}`, []];
const groupTerms = (n) => [`SELECT count(*) AS n FROM t GROUP BY ${list(n, (k) => `a + ${k}`)}`, []];
// An expression tree n deep: a chain of n - 1 concatenations under one comparison.
const depth = (n) => [`SELECT count(*) AS n FROM t WHERE ${Array.from({ length: n - 1 }, () => "a").join(" || ")} != ''`, []];
// [the limit's name, a statement of size n]: run at the limit, then one over it.
const CASES = [
  ["LIKE or GLOB pattern over 50 bytes", like, D1_LIMITS.likePatternLength],
  ["LIKE or GLOB pattern over 50 bytes", glob, D1_LIMITS.likePatternLength],
  ["over 100 bound parameters in one statement", params, D1_LIMITS.variableNumber],
  ["over 32 arguments to one SQL function", args, D1_LIMITS.functionArg],
  ["SQL statement over 100,000 bytes", sqlBytes, D1_LIMITS.sqlLength],
  ["over 100 columns", columns, D1_LIMITS.column],
  ["over 100 columns", resultColumns, D1_LIMITS.column],
  ["over 100 ORDER BY or GROUP BY terms (the column limit)", orderTerms, D1_LIMITS.column],
  ["over 100 ORDER BY or GROUP BY terms (the column limit)", groupTerms, D1_LIMITS.column],
  ["an expression tree over 100 deep", depth, D1_LIMITS.exprDepth],
];
const seeded = (db) => { db.exec("CREATE TABLE t (a TEXT); INSERT INTO t VALUES ('x');"); return db; };
const isLimit = (name) => (e) => e.d1Limit === name && e.message.startsWith("D1_ERROR: ") && e.message.endsWith(`[D1 limit: ${name}]`);

test("D1's documented limits are the ones enforced", () => {
  assert.deepEqual({ ...D1_LIMITS }, { likePatternLength: 50, variableNumber: 100, functionArg: 32, sqlLength: 100_000, column: 100, exprDepth: 100 });
  for (const db of [new D1Sqlite(), new D1().db, new FakeD1().db, zenithDb().db, newsDb().db, laneNewsDb()]) {
    assert.ok(db instanceof D1Sqlite);
    for (const [k, v] of Object.entries(D1_LIMITS)) assert.equal(db.limits[k], v, k);
  }
  const size = (sql) => Buffer.byteLength(sql);
  assert.equal(size(sqlBytes(100_000)[0]), 100_000);
  assert.equal(size(like(50)[1][0]), 50);
  assert.equal(size(glob(51)[1][0]), 51);
});

test("a statement over each limit throws, naming it, through D1, FakeD1 and the raw database; at the limit it runs", async () => {
  for (const [name, make, max] of CASES) {
    for (const [kind, open] of [["D1", () => new D1({ migrations: false })], ["FakeD1", () => new FakeD1()]]) {
      const ok = make(max), over = make(max + 1);
      await seeded(open()).prepare(ok[0]).bind(...ok[1]).run();
      await assert.rejects(seeded(open()).prepare(over[0]).bind(...over[1]).all(), isLimit(name), `${kind}: ${name}`);
    }
    const raw = seeded(new D1Sqlite());
    raw.prepare(make(max)[0]).all(...make(max)[1]);
    assert.throws(() => raw.prepare(make(max + 1)[0]).all(...make(max + 1)[1]), isLimit(name), `raw: ${name}`);
  }
});

test("a refused statement fails its whole batch, as on D1: nothing is written and no result is cut", async () => {
  for (const db of [seeded(new D1({ migrations: false })), seeded(new FakeD1())]) {
    const over = like(51);
    await assert.rejects(db.batch([db.prepare("INSERT INTO t VALUES ('y')"), db.prepare(over[0]).bind(...over[1])]),
      isLimit("LIKE or GLOB pattern over 50 bytes"));
    assert.deepEqual((await db.prepare("SELECT a FROM t ORDER BY a").all()).results.map((r) => r.a), ["x"]);
  }
  // exec and an error that is not a limit pass through unchanged.
  const raw = new D1Sqlite();
  assert.throws(() => raw.exec(`SELECT 1; ${sqlBytes(100_001)[0]}`), isLimit("SQL statement over 100,000 bytes"));
  assert.throws(() => raw.prepare("SELEC 1"), (e) => e.d1Limit === undefined && /syntax error/.test(e.message));
  assert.throws(() => raw.prepare("SELECT * FROM nowhere"), (e) => e.d1Limit === undefined && /no such table/.test(e.message));
});
