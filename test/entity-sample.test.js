// Phase 4 entity tags: scripts/entity-sample.mjs, the wrong-entity sample. It prints read-only SQL,
// draws a seeded sample from a pulled file, and writes only to --out outside the repo. Synthetic
// rows only (TST, TS2, Tstco ..., example.com).
import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zenithDb } from "./helpers/worker-env.js";
import * as S from "../scripts/entity-sample.mjs";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUTSIDE = join(tmpdir(), "zenith-entity-sample-test");
const NOW = Date.UTC(2026, 2, 18, 16, 0);
const io = (files = {}) => {
  const out = { logs: [], errs: [], reads: [], writes: [], dirs: [] };
  return Object.assign(out, {
    exec: () => `${REPO}\n`,
    log: (s) => out.logs.push(s), err: (s) => out.errs.push(s),
    readFileSync: (p) => { out.reads.push(p); if (p in files) return files[p]; throw new Error(`no file ${p}`); },
    writeFileSync: (p, body) => out.writes.push([p, body]), mkdirSync: (p) => out.dirs.push(p),
  });
};

// A synthetic pulled file: coverage and aux tags of several methods, two trap titles, a register row.
function pulled() {
  const methods = ["name", "name", "name", "source", "own_lane", "grade", "cik", "register_name", "usdot", "group"];
  const coverage = [], aux = [];
  for (let k = 1; k <= 160; k++) {
    const m = methods[k % methods.length];
    const unit = { item_id: k, entity_key: k % 3 ? "TST" : "tstbig", role: m === "name" ? "mention" : "subject", method: m, matched: m === "name" ? `alias:tstco ${k % 4}` : `${m}:x`,
      source_key: k === 7 ? "syn_register" : "syn_a", title: k % 41 === 0 ? "Tstco Flight Sciences wins award" : `Synthetic title ${k}`, url: `https://example.com/s/${k}`,
      nm_first_seen: "2026-03-10T00:00:00Z", excerpt: "synthetic excerpt", grader_entity: null };
    (k % 2 ? coverage : aux).push({ ...unit, pipeline: k % 2 ? "coverage" : "aux", grader_entity: k % 2 ? null : (k % 10 === 0 ? "Tstother Robotics" : "Tstco Innovation") });
  }
  coverage.push({ ...coverage[0], entity_key: "TS2", item_id: 1 }); // two subjects on one row
  return { coverage: [{ results: coverage }], aux, traps: [{ kind: "negative_alias", scope: "title", entity_key: "tstother", value: "Tstco Flight Sciences" }, { kind: "trap_note", scope: "title", entity_key: "TST", value: "Tstprod|Tstprod Two" }] };
}
const AUX = { sources: { syn_register: { entity: "syn_register", register: true } } };

test("entity-sample --print-sql: read-only SELECTs with a LIMIT, keyed plans, the window and universe as checked literals", async () => {
  const o = io();
  assert.equal(await S.main(["--print-sql", "--days", "30", "--now", new Date(NOW).toISOString()], o), 0);
  assert.equal(o.logs.length, 3);
  const db = zenithDb().db;
  for (const s of o.logs) {
    const sql = s.split("\n").slice(1).join(" ").replace(/;$/, "");
    assert.match(sql, /^SELECT /);
    assert.match(sql, /\bLIMIT \d+$/);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|REPLACE|DROP)\b/i);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(" | ");
    assert.doesNotMatch(plan.replace(/SCAN ie\b/, ""), /\bSCAN (i|g|entity_ids|items|aux_items)\b/, plan);
  }
  assert.ok(o.logs[0].includes("'2026-02-16T16:00:00.000Z'") && o.logs[0].includes("i.universe_id = 'u1'"));
  for (const bad of [["--print-sql", "--days", "0"], ["--print-sql", "--universe", "x'; --"]]) assert.equal(await S.main(bad, io()), 2, bad.join(" "));
});

test("entity-sample: --out or --in inside the repo exits 2 before reading anything", async () => {
  for (const argv of [["--in", join(OUTSIDE, "pulled.json"), "--out", join(REPO, "tmp-sample")], ["--in", join(REPO, "pulled.json"), "--out", OUTSIDE], ["--in", join(OUTSIDE, "p.json")]]) {
    const o = io();
    assert.equal(await S.main(argv, o), 2, argv.join(" "));
    assert.deepEqual([o.reads, o.writes, o.dirs], [[], [], []]);
  }
});

test("entity-sample: a repo folder whose name starts with two dots is inside the repo", async () => {
  for (const argv of [["--in", join(OUTSIDE, "pulled.json"), "--out", join(REPO, "..sample")], ["--in", join(REPO, "..pulled.json"), "--out", OUTSIDE]]) {
    const o = io();
    assert.equal(await S.main(argv, o), 2, argv.join(" "));
    assert.deepEqual([o.reads, o.writes, o.dirs], [[], [], []]);
  }
});

test("entity-sample: the draw is seeded, takes each row once, keeps the strata rules and quotas, and writes only to --out", async () => {
  const p = pulled();
  const a = S.draw(p, { seed: 7, aux: AUX }), b = S.draw(p, { seed: 7, aux: AUX }), c = S.draw(p, { seed: 8, aux: AUX });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.units.map((u) => u.item_id), c.units.map((u) => u.item_id));
  assert.ok(a.counts.total <= S.QUOTA.total + S.S4_METHODS.length * S.QUOTA.perMethod && a.counts.total >= 60, JSON.stringify(a.counts));
  const rows = a.units.map((u) => `${u.pipeline}|${u.item_id}`);
  assert.equal(new Set(rows).size, rows.length, "a row is drawn once");
  assert.ok(a.counts.S2 <= 15 && a.counts.S3 <= 10 && a.counts.S5 <= 30);
  const by = (s) => a.units.filter((u) => u.stratum === s);
  assert.ok(by("S5").every((u) => u.method === "name" || u.method === "register_name"));
  assert.ok(by("S2").some((u) => u.title === "Tstco Flight Sciences wins award") && by("S2").some((u) => u.source_key === "syn_register"));
  assert.ok(by("S3").some((u) => u.grader_entity === "Tstother Robotics") || by("S3").some((u) => u.item_id === 1));
  for (const m of S.S4_METHODS) assert.ok(by("S4").filter((u) => u.method === m).length >= 3, m);
  for (const list of Object.values(a.top_matched)) assert.ok(list.length <= 20);
  // main: reads --in, writes one file under --out, prints counts only.
  const inFile = join(OUTSIDE, "pulled.json");
  const o = io({ [inFile]: JSON.stringify(p) });
  assert.equal(await S.main(["--in", inFile, "--out", OUTSIDE, "--seed", "7", "--date", "2026-03-18"], o), 0);
  assert.deepEqual(o.writes.map(([f]) => f), [join(OUTSIDE, "entity-sample-2026-03-18.json")]);
  const written = JSON.parse(o.writes[0][1]);
  assert.equal(written.seed, 7);
  // The catalog read through io fails here, so main draws with no register sources.
  assert.deepEqual(written.units, S.draw(p, { seed: 7, aux: null }).units);
  assert.equal(o.logs.length, 1);
  assert.doesNotMatch(o.logs[0], /Synthetic title|Tstco|example\.com/);
});
