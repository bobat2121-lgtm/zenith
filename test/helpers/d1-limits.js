// D1's documented limits, enforced on every test database. Inside the Worker,
// D1 refuses a statement over any of these with an error (never a truncated
// result); a plain node:sqlite database accepts them, so without this a test
// passes code that fails in production. node:sqlite's `limits` option sets
// SQLite's own run-time limits (sqlite3_limit), and the LIKE or GLOB check runs
// when a pattern is first evaluated against a row, as on D1.
//
// Every test database is a D1Sqlite: test/helpers/d1.js (D1),
// test/helpers/worker-env.js (FakeD1, zenithDb, newsDb) and the lane report's
// news stand-in. An error from a limit is rethrown in D1's own form
// ("D1_ERROR: <sqlite message>: SQLITE_ERROR") with the limit named after it.
import { DatabaseSync } from "node:sqlite";

export const D1_LIMITS = Object.freeze({
  likePatternLength: 50, // bytes in one LIKE or GLOB pattern
  variableNumber: 100, // bound parameters in one statement (?1 to ?100)
  functionArg: 32, // arguments to one SQL function call
  sqlLength: 100_000, // bytes in one SQL statement
  column: 100, // columns in a table (SQLite also applies it to an index, a result set and ORDER BY / GROUP BY terms)
  exprDepth: 100, // depth of one expression tree; nested subqueries add up (D1: "Expression tree is too large (maximum depth 100)")
});

const NAMED = [
  [/LIKE or GLOB pattern too complex/i, `LIKE or GLOB pattern over ${D1_LIMITS.likePatternLength} bytes`],
  [/too many SQL variables|variable number must be between/i, `over ${D1_LIMITS.variableNumber} bound parameters in one statement`],
  [/too many arguments on function/i, `over ${D1_LIMITS.functionArg} arguments to one SQL function`],
  [/too many columns/i, `over ${D1_LIMITS.column} columns`],
  [/too many terms in (ORDER|GROUP) BY/i, `over ${D1_LIMITS.column} ORDER BY or GROUP BY terms (the column limit)`],
  [/Expression tree is too large/i, `an expression tree over ${D1_LIMITS.exprDepth} deep`],
];

// The limit an error came from, or null. `sql` tells a too-long statement from
// another SQLITE_TOOBIG.
export function d1LimitOf(e, sql) {
  const msg = String(e?.message || "");
  for (const [re, name] of NAMED) if (re.test(msg)) return name;
  if ((e?.errcode === 18 || /statement too long|string or blob too big/i.test(msg)) && sql != null
    && Buffer.byteLength(String(sql)) > D1_LIMITS.sqlLength) return `SQL statement over ${D1_LIMITS.sqlLength.toLocaleString("en-US")} bytes`;
  return null;
}

// Rethrows a limit error as D1 reports it, naming the limit; any other error unchanged.
function rethrow(e, sql) {
  const limit = d1LimitOf(e, sql);
  if (!limit) throw e;
  const err = new Error(`D1_ERROR: ${e.message}: ${e.errcode === 18 ? "SQLITE_TOOBIG" : "SQLITE_ERROR"} [D1 limit: ${limit}]`, { cause: e });
  for (const k of ["code", "errcode", "errstr"]) if (e[k] !== undefined) err[k] = e[k];
  err.d1Limit = limit;
  throw err;
}

const RUNS = new Set(["all", "get", "run", "iterate"]);
function guardStatement(stmt, sql) {
  return new Proxy(stmt, {
    get(target, key) {
      const v = Reflect.get(target, key, target);
      if (typeof v !== "function") return v;
      if (!RUNS.has(key)) return v.bind(target);
      return (...args) => { try { return v.apply(target, args); } catch (e) { return rethrow(e, sql); } };
    },
  });
}

// An in-memory node:sqlite database under D1's limits.
export class D1Sqlite extends DatabaseSync {
  constructor(path = ":memory:", options = {}) {
    super(path, { ...options, limits: { ...D1_LIMITS, ...options.limits } });
  }
  prepare(sql, ...rest) {
    let stmt;
    try { stmt = super.prepare(sql, ...rest); } catch (e) { rethrow(e, sql); }
    return guardStatement(stmt, sql);
  }
  exec(sql) {
    try { return super.exec(sql); } catch (e) { return rethrow(e, sql); }
  }
}
