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
