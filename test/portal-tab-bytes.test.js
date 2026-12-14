// The tab-state change (the Coverage and Auxiliary tabs keep their place; Load more appends in place) is page script
// and one class on the Load more paragraph. TB-1: the app's feed JSON and the grader-role reads keep their bytes,
// pinned by hash on a frozen clock and a fixed synthetic fixture (example.com, syn_* sources).
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadWorkerModule, sessionEnv, TOKENS } from "./helpers/portal.js";

const { worker } = await loadWorkerModule();
const COVERED = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));
const [CT] = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const NOW = Date.parse("2026-03-18T16:00:00.000Z");
const HOUR = 3_600_000;
const at = (ms) => new Date(NOW - ms).toISOString();

function seed(env) {
  const db = env.DB.db;
  for (let n = 1; n <= 12; n++) {
    const id = Number(db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
        skip_reason, attempts) VALUES (?, 'syn_a', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', NULL, 0)`)
      .run(900_000 + n, CT, `https://example.com/f/${n}`, `Synthetic feed item ${n}`, at(3 * HOUR), at(HOUR + n * 60_000), at(HOUR + n * 60_000)).lastInsertRowid);
    if (n % 4 === 0) continue;
    const score = [95, 82, 64, 30][n % 4];
    const band = score >= 90 ? "lead" : score >= 70 ? "digest" : score >= 40 ? "borderline" : "reject";
    const gid = Number(db.prepare(`INSERT INTO grades (item_id, ticker, run_id, rubric_version, model, score, band, why, note_hook, flags, confidence, read_source, graded_at)
      VALUES (?, ?, 'run-1', 'r-test', 'm', ?, ?, 'Synthetic why.', 'Synthetic hook.', '["reason:material"]', 0.8, 1, ?)`).run(id, CT, score, band, at(HOUR)).lastInsertRowid);
    db.prepare("UPDATE items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  }
  for (let n = 1; n <= 6; n++) {
    const id = Number(db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
        ingested_at, state, skip_reason, attempts, coverage_subject) VALUES (?, 'syn_c', 'synthco', 'Synthco', 'private', ?, ?, ?, NULL, ?, ?, 'pending', NULL, 0, 0)`)
      .run(950_000 + n, `https://example.com/fa/${n}`, `Synthetic aux item ${n}`, at(3 * HOUR), at(HOUR + n * 60_000), at(HOUR + n * 60_000)).lastInsertRowid);
    if (n % 3 === 0) continue;
    const score = n % 3 === 1 ? 91 : 66;
    const gid = Number(db.prepare(`INSERT INTO aux_grades (item_id, run_id, entity, covered_ticker, score, band, why, reads_through, flags, confidence, read_source, graded_at)
      VALUES (?, 'aux-1', 'Synthco', NULL, ?, ?, 'Synthetic aux why.', '[]', '["reason:material"]', 0.8, 1, ?)`).run(id, score, score >= 90 ? "lead" : "borderline", at(HOUR)).lastInsertRowid);
    db.prepare("UPDATE aux_items SET state = 'graded', grade_id = ? WHERE id = ?").run(gid, id);
  }
}

const sha = (t) => createHash("sha256").update(t).digest("hex").slice(0, 16);
async function bytes(env, path, token) {
  const r = await worker.fetch(new Request(`https://zenith.example.com${path}`, { headers: { authorization: `Bearer ${token}` } }), env, { waitUntil() {} });
  // Rubric versions change with every rubric edit; they are masked so this pin tracks only what the portal change could move.
  return `${r.status} ${sha((await r.text()).replace(/\b(r|a)-[0-9a-f]{12}\b/g, "$1-<version>"))}`;
}

const ROUTES = [
  ["/v1/feed?min_score=60&limit=40", "APP_TOKEN"],
  ["/v1/feed?order=newest&fold=latest&wide=split&limit=40", "APP_TOKEN"],
  ["/v1/aux/feed?min_score=60&limit=40", "APP_TOKEN"],
  ["/v1/aux/feed?order=newest&fold=latest&wide=split&limit=40", "APP_TOKEN"],
  [`/v1/recent?ticker=${CT}`, "GRADER_TOKEN"],
  ["/v1/labels", "GRADER_TOKEN"],
  ["/v1/aux/recent", "GRADER_TOKEN"],
  ["/v1/aux/labels", "GRADER_TOKEN"],
  ["/v1/stats", "GRADER_TOKEN"],
];

// Taken on the code before the change (origin/main at the branch point): the same bytes after it. A later change that
// means to alter one of these routes (or a covered.json sync that moves the first plain ticker) re-pins it here.
const PINNED = {
  "/v1/feed?min_score=60&limit=40": "200 08f9e3e577124dcc",
  "/v1/feed?order=newest&fold=latest&wide=split&limit=40": "200 395de040625e80cb",
  "/v1/aux/feed?min_score=60&limit=40": "200 a8877903e32987ea",
  "/v1/aux/feed?order=newest&fold=latest&wide=split&limit=40": "200 ab098fa4d53dfa2a",
  [`/v1/recent?ticker=${CT}`]: "200 1a856f5782428804",
  "/v1/labels": "200 5d4f265fd0676348",
  "/v1/aux/recent": "200 ae9347b65f29b51a",
  "/v1/aux/labels": "200 b700f4072567246e",
  "/v1/stats": "200 2c65bd33914a633f",
};

test("TB-1: the feed JSON and the grader-role reads keep their bytes", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const env = sessionEnv({ LABEL_REMOVE: "off" }); // LABEL_REMOVE=off: the base's label reads (label removal: test/label-remove.test.js)
    seed(env);
    const got = {};
    for (const [path, tok] of ROUTES) got[path] = await bytes(env, path, TOKENS[tok]);
    if (process.env.TB_PRINT) console.log(JSON.stringify(got, null, 2));
    assert.deepEqual(got, PINNED);
  } finally {
    mock.timers.reset();
  }
});
