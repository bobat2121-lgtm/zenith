// The two databases of a made-up copy as the backup scripts reach them: Wrangler's export, Time Travel, execute and the
// version's settings, on databases in memory. Nothing here reaches a network. Exports only.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dbNames } from "../../scripts/copy/common.mjs";
import { varsOf } from "./copies.js";
import { feedEnv } from "./feed.js";

// A database as wrangler d1 export writes it: each table and its rows, the numbering, then the indexes and triggers.
export function dumpSql(db) {
  const all = db.rows("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").filter((o) => !o.name.startsWith("sqlite_"));
  const lit = (v) => {
    if (v === null) return "NULL";
    if (typeof v === "number" || typeof v === "bigint") return String(v);
    if (typeof v !== "string") return `X'${Buffer.from(v).toString("hex")}'`;
    const t = `'${v.replaceAll("'", "''")}'`;
    return v.includes("\n") ? `replace(${t.replaceAll("\n", "\\n")},'\\n',char(10))` : t;
  };
  const out = ["PRAGMA defer_foreign_keys=TRUE;"];
  for (const t of all.filter((o) => o.type === "table")) {
    out.push(`${t.sql};`);
    for (const r of db.rows(`SELECT * FROM "${t.name}"`)) out.push(`INSERT INTO "${t.name}" (${Object.keys(r).map((c) => `"${c}"`).join(",")}) VALUES(${Object.values(r).map(lit).join(",")});`);
  }
  out.push("DELETE FROM sqlite_sequence;", ...db.rows("SELECT name, seq FROM sqlite_sequence").map((s) => `INSERT INTO "sqlite_sequence" ("name","seq") VALUES('${s.name}',${s.seq});`));
  for (const o of all.filter((x) => x.type !== "table")) out.push(`${o.sql};`);
  return `${out.join("\n")}\n`;
}

// A restore's last step, on a made-up build whose commit is on no branch: said as a step, with the leases that are held then.
export const redeployOn = (cloud, dbs = null) => ({ onMain: () => {}, redeploy: async () => { cloud.steps.push("deploy"); cloud.heldAtDeploy = dbs?.DB.rows("SELECT key FROM meta WHERE key LIKE 'tick_lease:%' ORDER BY key").map((r) => r.key); } });

// c: { copy, dbs: { DB, NEWS }, built } of a running copy. Both databases get the list of their migrations, as Wrangler
// keeps it. on: { "d1 export"|"load core"|...: (args, db) => result or undefined }, called before the step it names.
export function pairCloud(c, { on = {}, transaction = false, vars = varsOf(c.built.dir), feed = c.feed?.DB ?? feedEnv().DB } = {}) {
  const names = dbNames(c.copy), of = { [names.core]: ["core", c.dbs.DB], [names.mirror]: ["mirror", c.dbs.NEWS], "zenith-feed-db": ["feed", feed] };
  for (const [kind, db] of Object.values(of).filter(([kind]) => kind !== "feed")) {
    db.exec("CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
    for (const f of readdirSync(join(c.built.dir, "worker", kind === "core" ? "migrations" : "mirror-migrations")).sort()) db.db.prepare("INSERT INTO d1_migrations (name) VALUES (?) ON CONFLICT DO NOTHING").run(f);
  }
  const ok = (v) => ({ status: 0, stdout: JSON.stringify(v), stderr: "" });
  const cloud = { on, steps: [], slept: 0 };
  cloud.run = (args) => {
    const opt = (name) => args[args.indexOf(name) + 1];
    const [kind, db] = of[args[2] === "info" ? args[3] : args[2]] ?? [];
    const step = args[0] !== "d1" ? args.slice(0, 2).join(" ") : `${args[1] === "execute" ? (args.includes("--file") ? "load" : "sql") : args[1]} ${kind}`;
    cloud.steps.push(step);
    const r = cloud.on[step]?.(args, db);
    if (r) return r;
    if (step === "deployments status") return ok({ versions: [{ version_id: "v1", percentage: 100 }] });
    if (step === "versions view") return ok({ resources: { bindings: Object.entries(vars).map(([name, text]) => ({ type: "plain_text", name, text })) } });
    if (!db) throw new Error(`the stand-in does not know: ${args.join(" ")}`);
    if (args[1] === "export") { writeFileSync(opt("--output"), dumpSql(db)); return ok({}); }
    if (args[1] === "time-travel") return ok({ bookmark: `00000000-${kind}-bookmark` });
    if (args.includes("--file")) {
      const sql = readFileSync(opt("--file"), "utf8");
      try { db.exec(transaction ? `BEGIN;\n${sql}\nCOMMIT;` : sql); } catch (e) { if (transaction) db.exec("ROLLBACK"); return { status: 1, stdout: "", stderr: `${e.message}: SQLITE_ERROR` }; }
      return ok([]);
    }
    const sql = opt("--command");
    if (/^SELECT/.test(sql)) return ok([{ results: db.rows(sql), success: true }]);
    db.exec(sql);
    return ok([{ results: [], success: true }]);
  };
  cloud.io = (over = {}) => { const lines = []; return { lines, log: (l) => lines.push(l), run: cloud.run, sleep: async () => { cloud.slept++; }, apply: true, ...over }; };
  return cloud;
}
