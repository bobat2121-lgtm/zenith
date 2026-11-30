// Intake gates: the coverage and aux claim answers and the stored gate
// decisions of one ingest window, recorded before the intake gate changes
// (GG-0). test/fixtures/intake-gates-base.json holds that record
// (GG_RECORD=1 rewrites it); every later commit only compares against it.
//   claims: status and SHA-256 of the content-type, cache-control and body of
//           each claim answer, with no backlog (NB: every claimable row first
//           seen in the last 5 hours) and with one (BL: 3 rows first seen 7 to
//           30 hours ago and 25 fresh ones), limit 20, with and without
//           max_chars, in both pipelines.
//   gate:   (state, skip_reason, admit) of every row after one ingest window
//           through both ingests, with every gate case: dated 0, 10, 14.5, 18,
//           21, 21.5, 60 and 130 days before first sighting, undated, a
//           source's first poll, official records, an archive burst, a
//           register, a Legistar decision, an undated FPDS row, a muted
//           source, a bad URL and a rival the key-account gate drops.
// Synthetic rows only (example.com URLs, syn_* sources and run ids). Catalog
// sources are picked from the bundled catalogs at run time by their
// properties, never named here; two covered tickers are written TST and TS2
// and the rubric versions r-VERSION and a-VERSION before hashing. Fixed clock
// (mock.timers, Date only) and a fixed crypto.randomUUID for the claims.
//
// Then the intake gate switches (intake-gates.js), each against that record:
//   GG-1, GG-1b, GG-10  INTAKE_STALE_LINE: a dated row 14 to 21 days late
//                       outside a burst group takes the fast path, in the pure
//                       gate and through both ingests; a burst group keeps
//                       today's decision (split across two ingest runs: its
//                       first 4 rows stay admitted); such a row gets no story keys.
//   GG-2, GG-3          the window with the switch unset differs from the
//                       record only in those rows, with existing values only;
//                       a muted source's late row keeps stale_on_arrival.
//   GG-4, GG-4b, GG-5   INTAKE_DEFAULTS: unset GATE_* secrets read as the
//                       no-ceiling values (budget display, intake fast cap,
//                       the cron's release); off restores budget.js's defaults.
//   GG-6, GG-7, GG-8,   COVERAGE_DRAIN (off by default): off or unset, no probe
//   GG-9                and the record's bytes; on, a backlog is claimed and
//                       kept first, oldest first (also when the limit or the
//                       max_chars budget cannot take all of it); a failing
//                       probe is today's order.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";

hookJsonImports();
const { default: worker } = await import("../worker/src/index.js");
const { ingest } = await import("../worker/src/ingest.js");
const { ingestAux } = await import("../worker/src/auxiliary.js");
const { isRecordSource, isRegisterSource, isFpdsSource } = await import("../worker/src/records.js");
const { auxRoute } = await import("../worker/src/aux-route.js");
const { arrivalGate, LATE_WINDOW_DAYS, STALE_DAYS, ARCHIVE_SEED_MIN } = await import("../worker/src/lib.js");
const B = await import("../worker/src/budget.js");
const G = await import("../worker/src/intake-gates.js");
const R = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });

const FIXTURE = new URL("./fixtures/intake-gates-base.json", import.meta.url);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const iso = (ms) => new Date(ms).toISOString();

// --- Catalog picks (by property; sorted, first match) ----------------------------------------------
const CP = COVERED.counterparty || {};
const keys = (o) => Object.keys(o || {}).sort();
const routes = (k) => (CP[k]?.affects || []).some((t) => R.MATCH[t]);
const special = (k) => isRecordSource(k) || isRegisterSource(k) || isFpdsSource(k) || k.startsWith("legistar_") || k.startsWith("edgar_");
const plainCps = keys(CP).filter((k) => ["relationship", "customer", "program"].includes(CP[k].role) && !CP[k].group_routed && !CP[k].tag_affects
  && routes(k) && !special(k) && !Object.hasOwn(COVERED.sources, k));
const auxOnly = (k) => !Object.hasOwn(CP, k) && !Object.hasOwn(COVERED.sources, k) && auxRoute(k) != null && !AUX.sources[k].coverage_subject
  && !AUX.sources[k].group_routed;
const PICK = {
  own: keys(COVERED.sources).find((k) => !special(k) && !Object.hasOwn(CP, k)),
  rec: keys(COVERED.sources).find((k) => isRecordSource(k) && !k.startsWith("edgar_")) ?? keys(COVERED.sources).find((k) => isRecordSource(k)),
  cp: plainCps[0],
  burst: plainCps[1],
  mute: plainCps[2],
  seed: plainCps[3],
  rival: keys(CP).find((k) => CP[k].role === "rival" && !CP[k].tag_affects && !CP[k].group_routed && routes(k)),
  reg: keys(CP).find((k) => isRegisterSource(k) && !CP[k].group_routed && routes(k)),
  fpds: keys(CP).find((k) => isFpdsSource(k) && !CP[k].group_routed && routes(k)),
  leg: keys(CP).find((k) => k.startsWith("legistar_") && !CP[k].group_routed && routes(k)),
  aux: keys(AUX.sources).find((k) => auxOnly(k) && !special(k)),
  auxrec: keys(AUX.sources).find((k) => auxOnly(k) && AUX.sources[k].record === true && !k.startsWith("edgar_")),
};

// --- The gate window ----------------------------------------------------------------------------------
const EARLIER = Date.parse("2026-11-20T08:00:00.000Z");
const SEEN = Date.parse("2026-11-23T10:00:00.000Z");
// Every case row has its own first_seen (one second apart), so no group is an
// archive burst unless built as one; a source's first poll is EARLIER.
// [label, source pick, age in days (null: undated), url suffix, shared first_seen]
const CASES = [
  ...["own", "cp", "aux"].flatMap((p) => [0, 10, 14.5, 18, 21, 21.5, 60, 130, null].map((d) => [`${p}-${d == null ? "undated" : `${d}d`}`, p, d])),
  ["own-bad-url", "own", 0, null, null, "ftp"],
  ["rec-18d", "rec", 18], ["rec-60d", "rec", 60], ["rec-130d", "rec", 130],
  ["auxrec-18d", "auxrec", 18], ["auxrec-60d", "auxrec", 60],
  // A first poll with no earlier rows: all at one first_seen, 3 archive candidates (no burst).
  ["seed-0d", "seed", 0, null, "seed"], ["seed-18d", "seed", 18, null, "seed"], ["seed-30d", "seed", 30, null, "seed"], ["seed-undated", "seed", null, null, "seed"],
  // A later poll of 5 archive candidates at one first_seen: an archive burst.
  ["burst-16d-a", "burst", 16, null, "burst"], ["burst-16d-b", "burst", 16, null, "burst"], ["burst-16d-c", "burst", 16, null, "burst"],
  ["burst-30d", "burst", 30, null, "burst"], ["burst-undated", "burst", null, null, "burst"],
  ["mute-0d", "mute", 0], ["mute-18d", "mute", 18],
  ["reg-0d", "reg", 0], ["reg-18d", "reg", 18],
  ["fpds-undated", "fpds", null],
  ["leg-vote-0d", "leg", 0, "#vote-1"], ["leg-vote-18d", "leg", 18, "#vote-2"],
  ["rival-0d", "rival", 0], ["rival-18d", "rival", 18],
];
const GROUP_SEEN = { seed: SEEN + 3_600_000, burst: SEEN + 7_200_000 };

function gateNews(env, cases = CASES) {
  const ins = env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)");
  const used = new Set(cases.map((c) => c[1]));
  // A first poll for every source but the seed one, so later rows are not first-poll rows.
  for (const p of [...used].filter((p) => p !== "seed").sort()) {
    ins.run(PICK[p], `https://example.com/syn/gate/${p}-poll`, `Synthetic gate case ${p} first poll notice`, iso(EARLIER), iso(EARLIER));
  }
  cases.forEach(([label, p, days, suffix, group, scheme], k) => {
    const seen = group ? GROUP_SEEN[group] : SEEN + k * 1000;
    const url = `${scheme ?? "https"}://example.com/syn/gate/${label}${suffix ?? ""}`;
    ins.run(PICK[p], url, `Synthetic gate case ${label} update notice`, days == null ? null : iso(seen - days * DAY), iso(seen));
  });
}
const gateEnv0 = (extra = {}) => {
  const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
  env.DB.db.prepare(`INSERT INTO meta (key, value) VALUES ('nm_cursor', '0'), ('aux_nm_cursor', '0'), ('aux_cs_cursor', 'done'),
    ('aux_rv_cursor', 'done'), ('aux_owner_cleanup', 'done')`).run();
  env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, note, updated_at) VALUES (?, 'mute', 'Synthetic mute', ?)").run(PICK.mute, iso(EARLIER));
  return env;
};
// Each stored row's (state, skip_reason, admit), keyed by pipeline and case label.
function storedTuples(env) {
  const out = {};
  for (const [kind, table] of [["coverage", "items"], ["aux", "aux_items"]]) {
    for (const r of env.DB.rows(`SELECT url, state, skip_reason, admit FROM ${table} ORDER BY nm_rowid`)) {
      const label = String(r.url).replace(/^[a-z]+:\/\/example\.com\/syn\/gate\//, "").replace(/#.*$/, "");
      out[`${kind}:${label}`] = `${r.state}|${r.skip_reason ?? "-"}|${r.admit ?? "-"}`;
    }
  }
  return out;
}
async function gateWindow(extra = {}) {
  const env = gateEnv0(extra);
  gateNews(env);
  await ingest(env);
  await ingestAux(env);
  return storedTuples(env);
}

// --- The claims -------------------------------------------------------------------------------------
const PLAIN = COVERED.tickers.filter((t) => /^[A-Z]{3,5}$/.test(t));
const T = PLAIN[0], T2 = PLAIN[1];
const NOW = Date.parse("2026-05-12T14:30:00.000Z");
const ago = (ms) => iso(NOW - ms);
function normalize(text) {
  let s = text.split(R.RUBRIC_VERSION).join("r-VERSION");
  if (R.AUX_RUBRIC_VERSION) s = s.split(R.AUX_RUBRIC_VERSION).join("a-VERSION");
  return s.replace(new RegExp(`\\b${T}\\b`, "g"), "TST").replace(new RegExp(`\\b${T2}\\b`, "g"), "TS2");
}
async function fixedClock(fn) {
  let n = 0;
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const uuid = mock.method(globalThis.crypto, "randomUUID", () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`);
  try { return await fn(); } finally { uuid.mock.restore(); mock.timers.reset(); }
}
async function send(env, method, path, body, role = "grader") {
  const bearer = { admin: TOKENS.ADMIN_TOKEN, grader: TOKENS.GRADER_TOKEN, app: TOKENS.APP_TOKEN }[role];
  const init = { method, headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const pending = [];
  const r = await worker.fetch(new Request(`https://zenith.test${path}`, init), env, { waitUntil: (p) => { pending.push(p); } });
  const out = { status: r.status, ct: r.headers.get("content-type"), cc: r.headers.get("cache-control"), text: await r.text() };
  await Promise.all(pending);
  return out;
}
const digest = (r) => `${r.status} ${sha(`${r.ct}\n${r.cc}\n${normalize(r.text)}`)}`;

// Claimable rows: 25 fresh ones (first seen 10 to 250 minutes ago; every third
// without an excerpt) and, with a backlog, 3 first seen 7, 18 and 30 hours ago.
const OLD_HOURS = [7, 18, 30];
function claimRows(env, kind, backlog) {
  let n = 0;
  const add = (seenMs, excerpt) => {
    n++;
    const url = `https://example.com/syn/claim/${kind}/${n}`, title = `Synthetic claim row ${n} for the queue`;
    if (kind === "coverage") {
      env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state,
          attempts, excerpt, excerpt_status) VALUES (?, 'syn_src_claim', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0, ?, ?)`)
        .run(1000 + n, n % 2 ? T : T2, url, title, ago(seenMs + HOUR), ago(seenMs), ago(seenMs), excerpt, excerpt ? "ok" : null);
    } else {
      env.DB.db.prepare(`INSERT INTO aux_items (nm_rowid, source_key, entity_key, entity_name, status, url, title, published, category, nm_first_seen,
          ingested_at, state, attempts, coverage_subject, excerpt, excerpt_status) VALUES (?, 'syn_src_claim', 'synthwing', 'Synthwing', 'private', ?, ?, ?, NULL, ?, ?,
          'pending', 0, 0, ?, ?)`)
        .run(2000 + n, url, title, ago(seenMs + HOUR), ago(seenMs), ago(seenMs), excerpt, excerpt ? "ok" : null);
    }
  };
  const text = (k) => `Synthetic excerpt ${k}. `.repeat(20 + (k % 7) * 4);
  if (backlog) OLD_HOURS.forEach((h, k) => add(h * HOUR, k === 1 ? null : text(100 + k)));
  for (let k = 1; k <= 25; k++) add(k * 10 * MIN, k % 3 === 0 ? null : text(k));
}
const CLAIM_PATH = { coverage: "/v1/queue/claim", aux: "/v1/aux/claim" };
const CLAIM_SCENARIOS = [];
for (const kind of ["coverage", "aux"]) {
  for (const backlog of [false, true]) {
    for (const maxChars of [null, 5000]) {
      CLAIM_SCENARIOS.push({ name: `${kind} ${backlog ? "BL" : "NB"}${maxChars ? " max_chars" : ""}`, kind, backlog,
        body: { limit: 20, run_id: `syn_run_gates_${kind}`, model: "syn-model", ...(maxChars ? { max_chars: maxChars } : {}) } });
    }
  }
}
// One scenario's claim in a fresh database. extra: env additions; wrap(env): may replace env.DB first.
async function claimOnce(s, extra = {}, wrap = null) {
  return fixedClock(async () => {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
    claimRows(env, s.kind, s.backlog);
    if (wrap) wrap(env);
    return send(env, "POST", CLAIM_PATH[s.kind], s.body);
  });
}
async function claimDigests(extra = {}) {
  const out = {};
  for (const s of CLAIM_SCENARIOS) out[s.name] = digest(await claimOnce(s, extra));
  return out;
}

const want = () => JSON.parse(readFileSync(FIXTURE, "utf8"));

test("GG-0: the catalog picks exist and differ", () => {
  for (const [p, k] of Object.entries(PICK)) assert.ok(k, `a catalog source for ${p}`);
  assert.equal(new Set(Object.values(PICK)).size, Object.keys(PICK).length, "one source per case group");
  assert.ok(T && T2, "two plain covered tickers");
});

// INTAKE_STALE_LINE: "off" names a switch this record's commit does not read; later commits keep
// this exact call, so the same record is the switch's off proof.
test("GG-0: the claim answers and the gate window's stored decisions equal the record", async () => {
  const claims = await claimDigests();
  const gate = await gateWindow({ INTAKE_STALE_LINE: "off" });
  if (process.env.GG_RECORD === "1") {
    writeFileSync(FIXTURE, `${JSON.stringify({ about: "GG-0 (test/intake-gates.test.js): claim answer digests and stored gate decisions, synthetic rows, recorded before the intake gate changes", claims, gate }, null, 1)}\n`);
  }
  const w = want();
  assert.deepEqual(Object.keys(claims).sort(), Object.keys(w.claims).sort(), "the same claim scenarios");
  for (const [name, d] of Object.entries(w.claims)) assert.equal(claims[name], d, name);
  assert.deepEqual(gate, w.gate);
});

// --- INTAKE_STALE_LINE -----------------------------------------------------------------------------
const SKIPS = ["bad_url", "rival_no_key_account", "tag_outside_affects", "stale_on_arrival", "archive_seed", "undated_burst", "muted_source", "story_dup",
  "on_coverage", "grading_failed"];
const ADMITS = ["record_late", "seed_window", "seed_fresh", "vote", "register", "record_fresh", "source_cap", "rescue"];
const GATE_AT = Date.parse("2026-11-23T10:00:00.000Z");
const gateRow = (days) => ({ source_key: "syn_src_gate", published: days == null ? null : iso(GATE_AT - days * DAY), first_seen: iso(GATE_AT) });
const FLAGS = ["record", "seed", "burst", "ownLane", "sec", "fpds", "decision", "register", "capped"];
// Every combination of the gate's flags, in both pipelines.
const contexts = () => {
  const out = [];
  for (const pipeline of ["coverage", "aux"]) {
    for (let m = 0; m < 1 << FLAGS.length; m++) out.push({ pipeline, ...Object.fromEntries(FLAGS.map((f, i) => [f, Boolean(m & (1 << i))])) });
  }
  return out;
};
const AGES = [null, 0, 10, 14, 14.1, 18, 21, 21.1, 22, 60, 120, 121];

test("GG-1: lateLine admits 14.1, 18 and 21.0-day rows that are not seed, record or burst (admit NULL, or register / vote / source_cap); 21.1 stays stale", () => {
  assert.deepEqual([STALE_DAYS, LATE_WINDOW_DAYS], [14, 21]);
  for (const pipeline of ["coverage", "aux"]) {
    const ctx = { pipeline, lateLine: true };
    for (const d of [14.1, 18, 21]) {
      assert.deepEqual(arrivalGate(gateRow(d), ctx), { reason: null, admit: null }, `${pipeline} ${d}`);
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, ownLane: true }), { reason: null, admit: null });
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, register: true }), { reason: null, admit: "register" });
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, decision: true }), { reason: null, admit: "vote" });
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, capped: true }), { reason: null, admit: "source_cap" });
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, capped: true, ownLane: true }), { reason: null, admit: null }, "an own-lane row is never capped");
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, fpds: true }), { reason: null, admit: null }, "a dated FPDS row is not record_fresh");
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, burst: true }), { reason: "stale_on_arrival", admit: null }, "a burst group keeps today's decision");
      // Seed and record rows keep their own admissions.
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, seed: true }), { reason: null, admit: "seed_window" });
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, record: true }), { reason: null, admit: "record_late" });
      assert.deepEqual(arrivalGate(gateRow(d), { pipeline }), { reason: "stale_on_arrival", admit: null }, "without lateLine: today's gate");
    }
    for (const d of [21.1, 22, 60]) assert.deepEqual(arrivalGate(gateRow(d), ctx), { reason: "stale_on_arrival", admit: null }, `${pipeline} ${d}`);
    assert.deepEqual(arrivalGate(gateRow(21.1), { ...ctx, seed: true, burst: true }), { reason: "archive_seed", admit: null });
  }
});

test("GG-1: lateLine false is today's gate for every flag combination and age; lateLine true changes only 14-21-day rows outside seed, record and burst", () => {
  let changed = 0;
  for (const ctx of contexts()) {
    for (const d of AGES) {
      const today = arrivalGate(gateRow(d), ctx);
      assert.deepEqual(arrivalGate(gateRow(d), { ...ctx, lateLine: false }), today);
      const late = arrivalGate(gateRow(d), { ...ctx, lateLine: true });
      const inLine = d != null && d > STALE_DAYS && d <= LATE_WINDOW_DAYS && !ctx.seed && !ctx.record && !ctx.burst;
      if (!inLine) assert.deepEqual(late, today, JSON.stringify({ ctx, d }));
      else {
        assert.equal(today.reason, "stale_on_arrival", "the rows the line admits were stale");
        // The fast path's own decision for the same flags at 0 days.
        assert.deepEqual(late, arrivalGate(gateRow(0), ctx), JSON.stringify({ ctx, d }));
        changed++;
      }
      for (const r of [today, late]) {
        assert.ok(r.reason == null || SKIPS.includes(r.reason), r.reason);
        assert.ok(r.admit == null || ADMITS.includes(r.admit), r.admit);
      }
    }
  }
  assert.ok(changed > 0);
});

// One source's rows at one first_seen, dated `days` before it, after an earlier poll.
// from > 0: more rows of the same group (row numbers from `from`), no new poll.
function groupNews(env, pick, n, days, tag, from = 0) {
  const ins = env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)");
  if (from === 0) ins.run(PICK[pick], `https://example.com/syn/group/${tag}/poll`, `Synthetic group ${tag} first poll notice`, iso(EARLIER), iso(EARLIER));
  for (let k = from; k < from + n; k++) {
    ins.run(PICK[pick], `https://example.com/syn/group/${tag}/${k}`, `Synthetic group ${tag} row ${k} update notice`, iso(SEEN - days * DAY), iso(SEEN));
  }
}
const groupStates = (env, table, tag) => env.DB.rows(`SELECT url, state, skip_reason, admit FROM ${table} ORDER BY nm_rowid`)
  .filter((r) => new RegExp(`/group/${tag}/\\d+$`).test(r.url)).map((r) => `${r.state}|${r.skip_reason ?? "-"}|${r.admit ?? "-"}`);

test("GG-1b: through both ingests, 5 dated 16-day rows of one later poll (a burst group) stay stale_on_arrival; 4 such rows are admitted", async () => {
  for (const [n, want] of [[5, "skipped|stale_on_arrival|-"], [4, "pending|-|-"]]) {
    const env = gateEnv0();
    groupNews(env, "cp", n, 16, "cov");
    groupNews(env, "aux", n, 16, "aux");
    await ingest(env);
    await ingestAux(env);
    assert.deepEqual(groupStates(env, "items", "cov"), Array(n).fill(want), `coverage, ${n} rows`);
    assert.deepEqual(groupStates(env, "aux_items", "aux"), Array(n).fill(want), `aux, ${n} rows`);
  }
});

// The bound on a group that straddles ingest windows: a group is a burst once ARCHIVE_SEED_MIN of its
// archive candidates are in one window or already stored, so the rows before that stay admitted (the
// park statement never parks a dated row inside 21 days) and every later row keeps today's decision.
test("GG-1b: a burst group split across two ingest runs (4 rows, then 4) keeps its first 4 rows admitted and the other 4 stale_on_arrival; off, all 8 stale", async () => {
  assert.equal(ARCHIVE_SEED_MIN, 5);
  const admitted = ARCHIVE_SEED_MIN - 1;
  for (const [extra, head] of [[{}, "pending|-|-"], [{ INTAKE_STALE_LINE: "off" }, "skipped|stale_on_arrival|-"]]) {
    const env = gateEnv0(extra);
    groupNews(env, "cp", admitted, 16, "cov");
    groupNews(env, "aux", admitted, 16, "aux");
    await ingest(env);
    await ingestAux(env);
    groupNews(env, "cp", 4, 16, "cov", admitted);
    groupNews(env, "aux", 4, 16, "aux", admitted);
    const cov = await ingest(env);
    const aux = await ingestAux(env);
    assert.equal(cov.archive_parked_after_insert, 0, "coverage: no admitted row parked");
    assert.equal(aux.archive_parked_after_insert, 0, "aux: no admitted row parked");
    const want = [...Array(admitted).fill(head), ...Array(4).fill("skipped|stale_on_arrival|-")];
    assert.deepEqual(groupStates(env, "items", "cov"), want, `coverage ${JSON.stringify(extra)}`);
    assert.deepEqual(groupStates(env, "aux_items", "aux"), want, `aux ${JSON.stringify(extra)}`);
  }
});

test("GG-10: a late-line row stored pending has no story keys; a fresh copy of it first seen a day later is stored pending, not story_dup", async () => {
  const run = async (lateDays) => {
    const env = gateEnv0();
    const ins = env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)");
    for (const p of ["cp", "aux"]) ins.run(PICK[p], `https://example.com/syn/story/${p}/poll`, `Synthetic story ${p} first poll notice`, iso(EARLIER), iso(EARLIER));
    for (const p of ["cp", "aux"]) {
      ins.run(PICK[p], `https://example.com/syn/story/${p}/first`, "Synthetic robotics maker opens a second plant", iso(SEEN - lateDays * DAY), iso(SEEN));
    }
    await ingest(env);
    await ingestAux(env);
    for (const p of ["cp", "aux"]) {
      ins.run(PICK[p], `https://example.com/syn/story/${p}/copy`, "Synthetic robotics maker opens a second plant", iso(SEEN + DAY), iso(SEEN + DAY));
    }
    await ingest(env);
    await ingestAux(env);
    const row = (table, p, which) => ({ ...env.DB.rows(`SELECT state, skip_reason, admit, story_key, story_of FROM ${table} WHERE url = ?`,
      `https://example.com/syn/story/${p}/${which}`)[0] });
    return { cov: [row("items", "cp", "first"), row("items", "cp", "copy")], aux: [row("aux_items", "aux", "first"), row("aux_items", "aux", "copy")] };
  };
  const late = await run(18);
  for (const kind of ["cov", "aux"]) {
    const [first, copy] = late[kind];
    assert.deepEqual([first.state, first.skip_reason, first.admit, first.story_key], ["pending", null, null, null], `${kind}: the late row`);
    assert.deepEqual([copy.state, copy.skip_reason, copy.story_of], ["pending", null, null], `${kind}: its fresh copy`);
  }
  // The same pair with a fresh first row: the copy is held, so the keys would have matched.
  const fresh = await run(0);
  for (const kind of ["cov", "aux"]) assert.equal(fresh[kind][1].skip_reason, "story_dup", kind);
});

// The window's rows whose decision the late line changes, and what each becomes.
const LATE_LINE_CHANGES = {
  "coverage:own-14.5d": "pending|-|-", "coverage:own-18d": "pending|-|-", "coverage:own-21d": "pending|-|-",
  "coverage:cp-14.5d": "pending|-|-", "coverage:cp-18d": "pending|-|-", "coverage:cp-21d": "pending|-|-",
  "aux:aux-14.5d": "pending|-|-", "aux:aux-18d": "pending|-|-", "aux:aux-21d": "pending|-|-",
  "aux:rival-18d": "pending|-|-",
};

test("GG-2: both ingests with INTAKE_STALE_LINE unset (or an unknown value): the record except the 14-21-day rows outside seed, record, burst and muted sources, now admitted", async () => {
  const w = want().gate;
  for (const extra of [{}, { INTAKE_STALE_LINE: "maybe" }, { INTAKE_STALE_LINE: " ON " }]) {
    const got = await gateWindow(extra);
    assert.deepEqual(Object.keys(got), Object.keys(w), "the same rows, stored in the same order");
    const diff = Object.fromEntries(Object.keys(w).filter((k) => got[k] !== w[k]).map((k) => [k, got[k]]));
    assert.deepEqual(diff, LATE_LINE_CHANGES, JSON.stringify(extra));
    for (const k of Object.keys(LATE_LINE_CHANGES)) assert.match(w[k], /^skipped\|stale_on_arrival\|/, `${k} was stale`);
  }
  // Off, in any case and spacing: the record byte for byte (the GG-0 test runs the same call).
  assert.deepEqual(await gateWindow({ INTAKE_STALE_LINE: " Off " }), w);
});

test("GG-2: a muted source's 18-day row keeps stale_on_arrival in both pipelines, so Left out's Grade it sends it back to pending as before", async () => {
  for (const extra of [{}, { INTAKE_STALE_LINE: "off" }]) {
    const env = gateEnv0(extra);
    env.DB.db.prepare("INSERT INTO source_prefs (source_key, action, note, updated_at) VALUES (?, 'mute', 'Synthetic mute', ?)").run(PICK.aux, iso(EARLIER));
    groupNews(env, "mute", 1, 18, "mcov");
    groupNews(env, "aux", 1, 18, "maux");
    await ingest(env);
    await ingestAux(env);
    for (const [kind, table, tag] of [["coverage", "items", "mcov"], ["aux", "aux_items", "maux"]]) {
      assert.deepEqual(groupStates(env, table, tag), ["skipped|stale_on_arrival|-"], `${kind} ${JSON.stringify(extra)}`);
      const id = env.DB.rows(`SELECT id, url FROM ${table}`).find((r) => r.url.endsWith(`/group/${tag}/0`)).id;
      const r = await send(env, "POST", "/v1/left-out/grade", { kind, id }, "app");
      assert.equal(r.status, 200, `${kind}: ${r.text}`);
      assert.equal(JSON.parse(r.text).was, "stale_on_arrival", kind);
      assert.deepEqual(groupStates(env, table, tag).map((t) => t.split("|")[0]), ["pending"], kind);
    }
  }
});

test("GG-3: with the switches at their defaults every stored admit and skip_reason is an existing value", async () => {
  const got = await gateWindow();
  for (const t of Object.values(got)) {
    const [state, reason, admit] = t.split("|");
    assert.ok(["pending", "skipped"].includes(state), t);
    assert.ok(reason === "-" || SKIPS.includes(reason), t);
    assert.ok(admit === "-" || ADMITS.includes(admit), t);
  }
});

// --- INTAKE_DEFAULTS ---------------------------------------------------------------------------------
const NO_CEILING = { total: 1_000_000, per_source: 1_000_000, guard: 120, fast_cap: 0 };
const BUDGET_JS = { total: 20, per_source: 5, guard: 60, fast_cap: 10 };

test("GG-4: budgetSettings(gateEnv(env)) reads unset or blank GATE_* secrets as 1,000,000 / 1,000,000 / 120 / 0; a set secret wins; INTAKE_DEFAULTS=off gives budget.js's defaults", async () => {
  assert.deepEqual([B.GATE_BUDGET_TOTAL, B.GATE_BUDGET_PER_SOURCE, B.GATE_QUEUE_GUARD, B.GATE_FAST_CAP], [20, 5, 60, 10], "budget.js constants unchanged");
  assert.deepEqual(B.budgetSettings({}), BUDGET_JS, "budget.js alone is unchanged");
  assert.deepEqual(B.budgetSettings(G.gateEnv({})), NO_CEILING);
  assert.deepEqual(B.budgetSettings(G.gateEnv(undefined)), NO_CEILING);
  assert.deepEqual(B.budgetSettings(G.gateEnv({ GATE_BUDGET_TOTAL: " ", GATE_FAST_CAP: "" })), NO_CEILING, "blank reads as unset");
  assert.deepEqual(B.budgetSettings(G.gateEnv({ GATE_BUDGET_TOTAL: "7", GATE_FAST_CAP: "3" })), { ...NO_CEILING, total: 7, fast_cap: 3 }, "a set secret wins");
  assert.deepEqual(B.budgetSettings(G.gateEnv({ GATE_QUEUE_GUARD: "0" })), { ...NO_CEILING, guard: 0 }, "a set 0 wins too");
  for (const off of ["off", " OFF ", "Off"]) assert.deepEqual(B.budgetSettings(G.gateEnv({ INTAKE_DEFAULTS: off })), BUDGET_JS, off);
  for (const other of ["on", "nope", "0", ""]) assert.deepEqual(B.budgetSettings(G.gateEnv({ INTAKE_DEFAULTS: other })), NO_CEILING, `unknown value ${JSON.stringify(other)}`);
  // A copy keeps every binding, never edits the original, and is the original when nothing is missing.
  const db = zenithDb();
  const env = { DB: db, NEWS: "syn_news", GATE_BUDGET_TOTAL: "9" };
  const g = G.gateEnv(env);
  assert.notEqual(g, env);
  assert.equal(g.DB, db);
  assert.equal(g.NEWS, "syn_news");
  assert.deepEqual(Object.keys(env), ["DB", "NEWS", "GATE_BUDGET_TOTAL"]);
  const full = { DB: db, GATE_BUDGET_TOTAL: "1", GATE_BUDGET_PER_SOURCE: "2", GATE_QUEUE_GUARD: "3", GATE_FAST_CAP: "4" };
  assert.equal(G.gateEnv(full), full);
  assert.deepEqual(B.budgetSettings(G.gateEnv(full)), { total: 1, per_source: 2, guard: 3, fast_cap: 4 }, "the four secrets set: nothing changes");
});

test("GG-4: /v1/ops and the rescue and story_release answers report the no-ceiling budget when the secrets are unset; INTAKE_DEFAULTS=off reports budget.js's", async () => {
  for (const [extra, budget, left] of [[{}, NO_CEILING, 1_000_000], [{ INTAKE_DEFAULTS: "off" }, BUDGET_JS, 20],
    [{ GATE_BUDGET_TOTAL: "7", GATE_BUDGET_PER_SOURCE: "2", GATE_QUEUE_GUARD: "9", GATE_FAST_CAP: "1" }, { total: 7, per_source: 2, guard: 9, fast_cap: 1 }, 7]]) {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
    const ops = await send(env, "GET", "/v1/ops", undefined, "app");
    assert.equal(ops.status, 200);
    assert.deepEqual(JSON.parse(ops.text).grader.backlog.budget, budget, JSON.stringify(extra));
    for (const mode of ["rescue", "story_release"]) {
      const r = await send(env, "POST", "/v1/admin/requeue", { mode, since: "2026-11-01", dry_run: true }, "admin");
      assert.equal(r.status, 200, r.text);
      assert.equal(JSON.parse(r.text).budget_left_today, left, `${mode} ${JSON.stringify(extra)}`);
    }
  }
});

test("GG-4b: with no GATE_* secrets 11 fresh rows of one non-own-lane source store admit NULL in both pipelines; with INTAKE_DEFAULTS=off the 11th is source_cap", async () => {
  for (const [extra, last] of [[{}, null], [{ INTAKE_DEFAULTS: "off" }, "source_cap"]]) {
    const env = gateEnv0(extra);
    const ins = env.NEWS.db.prepare("INSERT INTO items (source_key, url, title, published, category, first_seen, notified) VALUES (?, ?, ?, ?, NULL, ?, 1)");
    for (const p of ["cp", "aux"]) {
      ins.run(PICK[p], `https://example.com/syn/cap/${p}/poll`, `Synthetic cap ${p} first poll notice`, iso(EARLIER), iso(EARLIER));
      for (let k = 0; k < 11; k++) {
        const seen = iso(SEEN + k * MIN);
        ins.run(PICK[p], `https://example.com/syn/cap/${p}/${k}`, `Synthetic cap ${p} row ${k} update notice`, seen, seen);
      }
    }
    await ingest(env);
    await ingestAux(env);
    for (const [p, table] of [["cp", "items"], ["aux", "aux_items"]]) {
      const admits = env.DB.rows(`SELECT url, admit FROM ${table} ORDER BY nm_rowid`).filter((r) => new RegExp(`/syn/cap/${p}/\\d+$`).test(r.url)).map((r) => r.admit);
      assert.deepEqual(admits, [...Array(10).fill(null), last], `${table} ${JSON.stringify(extra)}`);
    }
  }
});

// The cron on a Sunday 15:00Z (outside the stored brief's window and the 00:00 tick), offline.
async function tick(env) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("offline", { status: 404 });
  const pending = [];
  try {
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.UTC(2026, 0, 4, 15, 0) }, env, { waitUntil: (p) => { pending.push(p); } });
    await Promise.all(pending);
  } finally { globalThis.fetch = real; }
}

test("GG-5: a cron tick with no GATE_* secrets releases 30 held rows of one source; with INTAKE_DEFAULTS=off, 5", async () => {
  for (const [extra, released] of [[{}, 30], [{ INTAKE_DEFAULTS: "off" }, 5]]) {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, ...extra };
    const seen = iso(Date.UTC(2026, 0, 4, 9, 0));
    for (let k = 0; k < 30; k++) {
      env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen, nm_notified, ingested_at, state, attempts,
          excerpt, excerpt_status, admit) VALUES (?, 'syn_src_held', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0, 'Synthetic held text.', 'ok', 'seed_fresh')`)
        .run(5000 + k, T, `https://example.com/syn/held/${k}`, `Synthetic held row ${k} update notice`, seen, seen, seen);
    }
    await tick(env);
    assert.equal(env.DB.rows("SELECT COUNT(*) AS n FROM items WHERE released_at IS NOT NULL")[0].n, released, JSON.stringify(extra));
  }
});

// --- COVERAGE_DRAIN ----------------------------------------------------------------------------------
const recorder = (seen) => (env) => {
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { seen.push(sql); return prepare(sql); };
};
const COVERAGE = CLAIM_SCENARIOS.filter((s) => s.kind === "coverage");
const scenario = (name) => CLAIM_SCENARIOS.find((s) => s.name === name);

test("GG-6: COVERAGE_DRAIN unset, off or an unknown value: every coverage claim answers the record's bytes and no probe statement is prepared", async () => {
  const w = want().claims;
  for (const extra of [{}, { COVERAGE_DRAIN: "off" }, { COVERAGE_DRAIN: "yes" }, { COVERAGE_DRAIN: "true" }, { COVERAGE_DRAIN: "1" }, { COVERAGE_DRAIN_HOURS: "12" }]) {
    for (const s of COVERAGE) {
      const seen = [];
      assert.equal(digest(await claimOnce(s, extra, recorder(seen))), w[s.name], `${s.name} ${JSON.stringify(extra)}`);
      assert.ok(seen.length > 0);
      assert.ok(!seen.includes(G.DRAIN_PROBE_SQL) && !seen.some((q) => q.includes(G.DRAIN_ORDER)), `no probe and no drain order: ${s.name}`);
    }
  }
});

test("GG-6: COVERAGE_DRAIN=on: with no backlog the record's bytes; with one, the 3 old rows and the first 17 fresh rows of today's order, the answer still newest first", async () => {
  const w = want().claims;
  for (const on of ["on", " ON "]) {
    for (const name of ["coverage NB", "coverage NB max_chars"]) {
      const seen = [];
      assert.equal(digest(await claimOnce(scenario(name), { COVERAGE_DRAIN: on }, recorder(seen))), w[name], name);
      assert.ok(seen.includes(G.DRAIN_PROBE_SQL), "the probe ran");
    }
  }
  const r = await claimOnce(scenario("coverage BL"), { COVERAGE_DRAIN: "on" });
  assert.equal(r.status, 200);
  assert.notEqual(digest(r), w["coverage BL"]);
  const body = JSON.parse(r.text);
  const ages = body.items.map((it) => NOW - Date.parse(it.first_seen));
  assert.equal(body.items.length, 20);
  assert.deepEqual(ages.filter((a) => a > 6 * HOUR), OLD_HOURS.map((h) => h * HOUR), "the 3 old rows, last in the newest-first answer");
  // Today's order among the fresh rows: rows with an excerpt first, then newest first (fresh row k is first seen k * 10 minutes ago).
  const first17 = Array.from({ length: 25 }, (_, i) => i + 1).sort((a, b) => (a % 3 === 0) - (b % 3 === 0) || a - b).slice(0, 17);
  assert.deepEqual(ages.filter((a) => a <= 6 * HOUR), first17.sort((a, b) => a - b).map((k) => k * 10 * MIN), "the first 17 fresh rows of today's order");
  assert.deepEqual(ages, [...ages].sort((a, b) => a - b), "newest first");
  assert.equal(body.remaining, 8);
  // COVERAGE_DRAIN_HOURS moves the cutoff: at 20 hours only the 30-hour row is backlog, so the 18-hour row (no excerpt) waits;
  // the 7-hour row (with an excerpt) still comes in today's order. An out-of-range value reads as 6.
  const h20 = JSON.parse((await claimOnce(scenario("coverage BL"), { COVERAGE_DRAIN: "on", COVERAGE_DRAIN_HOURS: "20" })).text);
  assert.deepEqual(h20.items.map((it) => NOW - Date.parse(it.first_seen)).filter((a) => a > 6 * HOUR), [7 * HOUR, 30 * HOUR]);
  for (const bad of ["0", "73", "x", "6.5"]) {
    const b = JSON.parse((await claimOnce(scenario("coverage BL"), { COVERAGE_DRAIN: "on", COVERAGE_DRAIN_HOURS: bad })).text);
    assert.deepEqual(b.items.map((it) => it.item_id), body.items.map((it) => it.item_id), bad);
  }
  assert.deepEqual([G.drainHours({}), G.drainHours({ COVERAGE_DRAIN_HOURS: "1" }), G.drainHours({ COVERAGE_DRAIN_HOURS: "72" }),
    G.drainHours({ COVERAGE_DRAIN_HOURS: " 12 " })], [6, 1, 72, 12]);
});

test("GG-7: COVERAGE_DRAIN=on: the old rows survive the max_chars trim; the trimmed rows go back to the queue with the attempt refunded", async () => {
  let env;
  const r = await claimOnce(scenario("coverage BL max_chars"), { COVERAGE_DRAIN: "on" }, (e) => { env = e; });
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  assert.ok(body.trimmed > 0, "the budget trims");
  const ages = body.items.map((it) => NOW - Date.parse(it.first_seen));
  assert.deepEqual(ages.filter((a) => a > 6 * HOUR), OLD_HOURS.map((h) => h * HOUR), "every old row kept");
  const kept = new Set(body.items.map((it) => it.item_id));
  const claimedAt = env.DB.rows("SELECT id, state, claim_id, attempts FROM items WHERE attempts > 0 OR claim_id IS NOT NULL");
  assert.deepEqual(claimedAt.map((x) => x.id).sort((a, b) => a - b), [...kept].sort((a, b) => a - b), "only the kept rows hold a claim or an attempt");
  // The kept rows are the head of the claim order over every claimable row.
  const all = env.DB.rows("SELECT id AS item_id, nm_first_seen AS first_seen, excerpt_status FROM items").map((x) => ({ ...x }));
  const order = all.sort(G.drainCompare(ago(6 * HOUR))).map((x) => x.item_id);
  assert.deepEqual(order.slice(0, kept.size).sort((a, b) => a - b), [...kept].sort((a, b) => a - b));
});

test("GG-7: drainCompare matches the claim's SQL order on the same rows", () => {
  const db = zenithDb();
  claimRows({ DB: db }, "coverage", true);
  const cutoff = ago(6 * HOUR);
  const cols = "id AS item_id, nm_first_seen AS first_seen, excerpt_status";
  const sql = db.rows(`SELECT ${cols} FROM items ORDER BY ${G.DRAIN_ORDER}`.replaceAll("?6", "?1"), cutoff).map((x) => x.item_id);
  const js = db.rows(`SELECT ${cols} FROM items`).map((x) => ({ ...x })).sort(G.drainCompare(cutoff)).map((x) => x.item_id);
  assert.deepEqual(js, sql);
  assert.equal(sql.length, 28);
});

// A deeper backlog: 6 rows first seen 8 to 18 hours ago (the 18-hour one without an excerpt, the others
// with 1,440 characters each) and 3 fresh rows with short excerpts, all with COVERAGE_DRAIN=on.
const DEEP_HOURS = [8, 10, 12, 14, 16, 18];
async function deepClaim(body) {
  return fixedClock(async () => {
    const env = { DB: zenithDb(), NEWS: newsDb(), ...TOKENS, COVERAGE_DRAIN: "on" };
    const add = (n, seenMs, excerpt) => env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, published, category, nm_first_seen,
        nm_notified, ingested_at, state, attempts, excerpt, excerpt_status) VALUES (?, 'syn_src_claim', ?, ?, ?, ?, NULL, ?, 1, ?, 'pending', 0, ?, ?)`)
      .run(3000 + n, T, `https://example.com/syn/deep/${n}`, `Synthetic deep backlog row ${n}`, ago(seenMs + HOUR), ago(seenMs), ago(seenMs), excerpt,
        excerpt ? "ok" : null);
    DEEP_HOURS.forEach((h, k) => add(k, h * HOUR, h === 18 ? null : "Synthetic backlog text. ".repeat(60)));
    [10, 20, 30].forEach((m, k) => add(10 + k, m * MIN, "Synthetic fresh text."));
    const r = await send(env, "POST", "/v1/queue/claim", { run_id: "syn_run_gates_deep", model: "syn-model", ...body });
    assert.equal(r.status, 200, r.text);
    return JSON.parse(r.text).items.map((it) => (NOW - Date.parse(it.first_seen)) / HOUR).sort((a, b) => a - b);
  });
}

test("GG-6: COVERAGE_DRAIN=on with more backlog than the limit claims the oldest backlog rows (oldest first before the excerpt rule)", async () => {
  assert.deepEqual(await deepClaim({ limit: 2 }), [16, 18]);
  assert.deepEqual(await deepClaim({ limit: 4 }), [12, 14, 16, 18]);
  assert.deepEqual(await deepClaim({ limit: 7 }), [1 / 6, 8, 10, 12, 14, 16, 18], "then the newest fresh row");
});

test("GG-7: COVERAGE_DRAIN=on: when max_chars cannot keep every backlog row, the trim keeps the oldest ones", async () => {
  // Costs (excerpt + 200): 18 h 200, 16 h 1,640, 14 h 1,640, 12 h 1,640 (5,120 > 5,000: trimmed with the rest).
  assert.deepEqual(await deepClaim({ limit: 6, max_chars: 5000 }), [14, 16, 18]);
  assert.deepEqual(await deepClaim({ limit: 9, max_chars: 5000 }), [14, 16, 18]);
});

test("GG-8: the aux claim answers the record's bytes with every intake switch set either way", async () => {
  const w = want().claims;
  for (const extra of [{ COVERAGE_DRAIN: "on" }, { COVERAGE_DRAIN: "on", INTAKE_STALE_LINE: "off", INTAKE_DEFAULTS: "off" }]) {
    for (const s of CLAIM_SCENARIOS.filter((x) => x.kind === "aux")) assert.equal(digest(await claimOnce(s, extra)), w[s.name], `${s.name} ${JSON.stringify(extra)}`);
  }
});

test("GG-9: a failing drain probe is today's order (200, the record's bytes) and warns once", async () => {
  const w = want().claims;
  const warn = mock.method(console, "warn", () => {});
  try {
    for (const name of ["coverage BL", "coverage BL max_chars"]) {
      const r = await claimOnce(scenario(name), { COVERAGE_DRAIN: "on" }, (env) => {
        const prepare = env.DB.prepare.bind(env.DB);
        env.DB.prepare = (sql) => { if (sql === G.DRAIN_PROBE_SQL) throw new Error("D1_ERROR: synthetic probe failure"); return prepare(sql); };
      });
      assert.equal(r.status, 200);
      assert.equal(digest(r), w[name], name);
    }
    assert.equal(warn.mock.calls.filter((c) => String(c.arguments[0]).startsWith("coverage drain")).length, 1);
  } finally { warn.mock.restore(); }
});

test("GG-9: unknown switch values read as the defaults; coverageDrain sends no statement unless on", async () => {
  for (const v of [undefined, "", "on", "ON", "yes", "0", "of"]) assert.equal(G.staleLineOn({ INTAKE_STALE_LINE: v }), true, String(v));
  for (const v of ["off", " OFF ", "Off"]) assert.equal(G.staleLineOn({ INTAKE_STALE_LINE: v }), false, v);
  assert.equal(G.staleLineOn(undefined), true);
  const calls = [];
  const db = { prepare: (sql) => { calls.push(sql); return { bind: () => ({ first: async () => null }) }; } };
  for (const v of [undefined, "", "off", "yes", "true", "1", "onn"]) {
    assert.deepEqual(await G.coverageDrain({ COVERAGE_DRAIN: v }, db, iso(NOW)), { backlog: false, cutoff: null }, String(v));
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await G.coverageDrain({ COVERAGE_DRAIN: " On " }, db, iso(NOW)), { backlog: false, cutoff: ago(6 * HOUR) });
  assert.deepEqual(calls, [G.DRAIN_PROBE_SQL]);
});

test("GG-9: the drain probe binds 3 parameters and reads pending and claimed rows through indexes (no SCAN items)", () => {
  const db = zenithDb();
  const plan = db.rows(`EXPLAIN QUERY PLAN ${G.DRAIN_PROBE_SQL}`, iso(NOW), ago(30 * MIN), ago(6 * HOUR)).map((r) => r.detail);
  assert.ok(plan.length > 0);
  assert.ok(!plan.some((d) => /^SCAN items\b/.test(d)), plan.join(" / "));
  assert.deepEqual([...new Set(G.DRAIN_PROBE_SQL.match(/\?\d+/g))].sort(), ["?1", "?2", "?3"]);
});
