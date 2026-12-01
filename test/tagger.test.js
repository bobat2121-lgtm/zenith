// Phase 4 entity tags: the tag rules of worker/src/tagger.js on a synced synthetic registry
// (test/fixtures/registry/: TST, TS2, TSTX, TSTY, Tstco ..., TESTUEI0000n, example.com). R-T1..R-T5,
// R-T7, R-T8, R-T10, R-T12; W-RA3-1 routeFor parity, W-RA3-2 group routing, W-RA3-3 USDOT.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, newsDb, TOKENS } from "./helpers/worker-env.js";
import * as B from "../scripts/registry-bundle.mjs";

hookJsonImports();
const T = await import("../worker/src/tagger.js");
const R = await import("../worker/src/registry.js");
const A = await import("../worker/src/registry-admin.js");
const { routeFor, mediaMatch } = await import("../worker/src/ingest.js");

const FIX = fileURLToPath(new URL("./fixtures/registry/", import.meta.url));
const SRC = new URL("../worker/src/", import.meta.url);
const BUNDLE = (await B.buildBundle({ pub: B.readPublic(join(FIX, "public")), nm: await B.readNm(join(FIX, "nm")) })).bundle;
const readJson = (p) => JSON.parse(readFileSync(join(FIX, "public", p), "utf8"));
const CATALOG = { covered: readJson("worker/src/covered.json"), aux: readJson("worker/src/aux-sources.json") };
const WHO = { actor: "admin", via: "token", request_id: null };
const newEnv = () => ({ DB: zenithDb(), NEWS: newsDb(), ...TOKENS });
async function syncedEnv() {
  const env = newEnv();
  const r = await A.registryAdmin(env, { op: "sync", bundle: BUNDLE, force: true }, WHO);
  assert.equal(r.status, 200);
  return env;
}
async function edit(env, body) {
  const r = await A.registryAdmin(env, body, WHO);
  assert.equal(r.status, 200, await r.clone().text());
}
const ENV = await syncedEnv();
const REG = await R.loadRegistry(ENV);
assert.ok(REG, "the synthetic registry loads");

// "entity:role:method", sorted.
const tagsOf = (row, pipeline, { reg = REG, catalog = CATALOG } = {}) => T.tagRow(row, pipeline, reg, { catalog }).map((t) => `${t.e}:${t.r}:${t.m}`).sort();
const cov = (source_key, title, over = {}) => ({ id: 1, source_key, title, url: "https://example.com/c/1", ticker: null, role: null, affects: null, universe_id: "u1", ...over });
const aux = (source_key, entity_key, title, over = {}) => ({ id: 1, source_key, entity_key, title, url: "https://example.com/a/1", coverage_subject: 0, affects: null, universe_id: "u1", ...over });
const MEDIA = (title) => aux("ia_media_tstwire", "media_tstwire", title);

test("R-T1: own-lane rows: subject when the title names the company (any name, the ticker, a guarded name), else publisher", () => {
  for (const title of ["Tstco wins a contract", "Tstco Innovation, Inc. reports results", "TST shares rise", "Tstrike day at the plant", "TstScope ships"]) {
    assert.ok(tagsOf(cov("tst_news", title, { ticker: "TST" }), "coverage").includes("TST:subject:own_lane"), title);
  }
  assert.deepEqual(tagsOf(cov("tst_news", "Industry roundup for the week", { ticker: "TST" }), "coverage"), ["TST:publisher:own_lane"]);
  // A one-token name names the company only as written (the title pass may still find a mention); a
  // negative alias span does not name it.
  assert.deepEqual(tagsOf(cov("tst_news", "tstco is lower case here", { ticker: "TST" }), "coverage"), ["TST:mention:name"]);
  assert.deepEqual(tagsOf(cov("tst_news", "Tstco Flight Sciences visits", { ticker: "TST" }), "coverage"), ["TST:publisher:own_lane"]);
  // The CIK of an EDGAR URL confirms the own company even when the title does not name it.
  assert.deepEqual(tagsOf(cov("tst_news", "Form 8-K", { ticker: "TST", url: "https://www.sec.gov/Archives/edgar/data/1010101/000101010126000001/x.htm" }), "coverage"),
    ["TST:subject:cik"]);
});

test("R-T1: a counterparty rival row routed to T: subject = the source's entity, watch T, never subject T", () => {
  const row = cov("tstbig_rival", "Tstbig Robotics opens a plant", { ticker: "TS2", role: "rival", affects: "TST,TS2" });
  assert.deepEqual(tagsOf(row, "coverage"), ["TS2:watch:route", "tstbig:subject:source"]);
  const named = tagsOf(cov("tstbig_rival", "Tstbig Robotics wins at Tstco", { ticker: "TST", role: "rival", affects: "TST,TS2" }), "coverage");
  assert.ok(named.includes("tstbig:subject:source") && named.includes("TST:mention:name") && !named.some((t) => t.startsWith("TST:subject")), named.join());
});

test("R-T1: coverage-subject rows give watch only; the source's entity is context; a runtime key of the company is its subject", () => {
  // tstpeer is a peer and a coverage-subject source for TST.
  assert.deepEqual(tagsOf(aux("tstpeer", "tstpeer", "Quarterly update", { coverage_subject: 1, affects: "TST" }), "aux"), ["TST:watch:filter"]);
  assert.deepEqual(tagsOf(aux("tstpeer", "tstpeer", "Tstpeer opens a depot", { coverage_subject: 1, affects: "TST" }), "aux"), ["TST:watch:filter", "tstpeer:mention:name"]);
  // ia_tstpeer: the company's own channel under a runtime key (aux-route.js routes it to tstpeer, no coverage_subject).
  assert.deepEqual(tagsOf(aux("ia_tstpeer", "tstpeer", "Quarterly update"), "aux"), ["tstpeer:subject:source"]);
  // A partner-mention filter (tst_rel): watch for its affects, no subject.
  assert.deepEqual(tagsOf(aux("tst_rel", "tst_rel", "A partner note", { coverage_subject: 1, affects: "TST" }), "aux"), ["TST:watch:filter"]);
});

test("R-T1: media and managed rows get no routing subject; EDGAR URLs (unpadded CIK) and FPDS UEIs give subjects", () => {
  assert.deepEqual(tagsOf(MEDIA("Weekly roundup"), "aux"), []);
  assert.deepEqual(tagsOf(aux("managed_0123456789abcdef0123456789abcdef", "managed_0123456789abcdef0123456789abcdef", "Weekly roundup"), "aux"), []);
  assert.deepEqual(tagsOf(aux("syn_filings", "syn_filings", "Form 10-Q", { url: "https://www.sec.gov/Archives/edgar/data/303/000000030326000001/x.htm" }), "aux"),
    ["TSTX:subject:cik", "syn_filings:subject:source"]);
  assert.deepEqual(tagsOf(aux("fpds_tst", "fpds", "Contract award", { coverage_subject: 1, affects: "TST" }), "aux"), ["TST:subject:uei", "fpds:watch:source"]);
});

test("R-T2: word boundaries: a phrase never matches inside a longer word", () => {
  assert.deepEqual(tagsOf(MEDIA("Tst Auto delivers a truck"), "aux"), ["TST:mention:name", "ka_tstprogram_alpha:mention:name"], "a shared phrase gives both mentions");
  for (const title of ["Robotst Autonomy raises", "Symtst Autonomous launches", "XTst Auto", "Tst Autos ship"]) assert.deepEqual(tagsOf(MEDIA(title), "aux"), [], title);
});

test("R-T3: negative-alias spans veto only their near entity's overlapping matches; a scope-lda trap never vetoes a title", async () => {
  assert.deepEqual(tagsOf(MEDIA("Tstco Flight Sciences wins award"), "aux"), []);
  assert.deepEqual(tagsOf(MEDIA("Tstco Innovation and Tstco Flight Sciences team up"), "aux"), ["TST:mention:name"]);
  // TSTCO HEALTH is an lda-scope register trap of TST: a title still tags Tstco in TST's source context.
  assert.deepEqual(tagsOf(cov("tstpartner_press", "Tstco Health expands", { ticker: "TST", role: "relationship", affects: "TST" }), "coverage"),
    ["TST:mention:name", "tstpartner:subject:source"]);
  // The peer keeps its mention; TST (guarded Tstatlas) and tstatlas (context only) get nothing on a media row.
  assert.deepEqual(tagsOf(MEDIA("Tstbig Robotics Tstatlas humanoid walks"), "aux"), ["tstbig:mention:name"]);
  // In TST's context tstatlas (a key account) would match; a title trap near tstatlas naming the peer vetoes it and keeps tstbig.
  const env = await syncedEnv();
  const row = cov("tstpartner_press", "Tstbig Robotics Tstatlas humanoid walks", { ticker: "TST", role: "relationship", affects: "TST" });
  assert.ok(tagsOf(row, "coverage", { reg: await R.loadRegistry(env, { maxAgeMs: 0 }) }).includes("tstatlas:mention:name"));
  await edit(env, { op: "add", ids: [{ kind: "negative_alias", scope: "title", lens: "u1", entity_key: "tstatlas", value: "Tstbig Robotics Tstatlas", qualifier: { class: "off_entity" } }] });
  const after = tagsOf(row, "coverage", { reg: await R.loadRegistry(env, { maxAgeMs: 0 }) });
  assert.deepEqual(after, ["TST:watch:route", "tstbig:mention:name", "tstpartner:subject:source"]);
});

test("R-T4: register rows: an off-entity trap name gives no tag, a collision gives its other entity, a listed name its subject; the register's traps apply to the title pass", async () => {
  const reg = (title) => aux("txdmv_av_authorizations", "txdmv_av", title, { coverage_subject: 1, affects: "TST,TS2" });
  const subjects = (title, r = REG) => tagsOf(reg(title), "aux", { reg: r }).filter((t) => t.includes(":subject:"));
  assert.deepEqual(subjects('New authorization: "Tstco Flight Sciences"'), []);
  assert.deepEqual(subjects('New authorization: "Tstbot Auto TX Inc."'), ["tstbot:subject:register_name"]);
  assert.deepEqual(subjects('New authorization: "Tstatlas Freight LLC"'), ["tstatlas:subject:register_name"]);
  assert.deepEqual(subjects("New authorization: “Tstco Innovation Inc.”"), ["TST:subject:register_name"]);
  assert.deepEqual(subjects('New authorization: "Unknown Carrier LLC"'), []);
  // A txdmv-scope trap near tstatlas vetoes its title match on txdmv rows only.
  const env = await syncedEnv();
  await edit(env, { op: "add", ids: [{ kind: "negative_alias", scope: "txdmv", entity_key: "tstatlas", value: "Tstatlas Energy Labs", qualifier: { class: "off_entity" } }] });
  const r = await R.loadRegistry(env, { maxAgeMs: 0 });
  assert.ok(!tagsOf(reg("Tstatlas Energy Labs opens a depot"), "aux", { reg: r }).some((t) => t.startsWith("tstatlas:")));
  assert.ok(tagsOf(MEDIA("Tstatlas Energy Labs opens a depot"), "aux", { reg: r }).includes("tstatlas:mention:name"));
});

test("R-T5: grade corroboration: a covered grade with a non-grade tag of T is a subject, without one a mention; a one-token grader name resolves to nothing", () => {
  const grades = [
    { id: 1, item_id: 10, entity: "Tstco Innovation", covered_ticker: "TST", band: "covered" },
    { id: 2, item_id: 11, entity: "Tstco Innovation", covered_ticker: "TST", band: "covered" },
    { id: 3, item_id: 12, entity: "Tstpeer", covered_ticker: null, band: "digest" },
    { id: 4, item_id: 13, entity: "Tstbig Robotics", covered_ticker: null, band: "digest" },
    { id: 5, item_id: 14, entity: "Tstpeer", covered_ticker: null, band: "digest" },
  ];
  const nonGrade = new Map([[10, [{ e: "TST" }]], [14, [{ e: "tstpeer" }]]]);
  const out = T.gradeTags("aux", grades, nonGrade, REG);
  const flat = (id) => (out.get(id) || []).map((t) => `${t.e}:${t.r}:${t.m}:${t.x}`);
  assert.deepEqual(flat(10), ["TST:subject:grade:ticker:TST"]);
  assert.deepEqual(flat(11), ["TST:mention:grade:ticker:TST"]);
  assert.deepEqual(flat(12), [], "one token, no context: ambiguous");
  assert.deepEqual(flat(13), ["tstbig:mention:grade:display_name:tstbig robotics"]);
  assert.deepEqual(flat(14), ["tstpeer:subject:grade:display_name:tstpeer"], "one token resolves inside the row's tag set");
  // Coverage: the one tag of a grade is its ticker's entity.
  const c = T.gradeTags("coverage", [{ id: 7, item_id: 20, ticker: "TST", band: "digest" }, { id: 8, item_id: 20, ticker: "TS2", band: "reject" }], new Map([[20, [{ e: "TS2" }]]]), REG);
  assert.deepEqual(c.get(20).map((t) => `${t.e}:${t.r}`).sort(), ["TS2:subject", "TST:mention"]);
});

test("R-T7: tagger.js and registry.js import none of delivery, discord, budget, ingest, tuning, auxiliary; no news-monitor-db; writes only item_entities and meta", () => {
  const banned = ["delivery.js", "discord.js", "budget.js", "ingest.js", "tuning.js", "auxiliary.js", "expansion.js", "sec-parties.js"];
  const walk = (file, seen = new Set()) => {
    if (seen.has(file)) return seen;
    seen.add(file);
    const text = readFileSync(new URL(file, SRC), "utf8");
    for (const m of text.matchAll(/^\s*import\s[^;]*?from\s+"\.\/([^"]+)"/gm)) if (m[1].endsWith(".js")) walk(m[1], seen);
    return seen;
  };
  for (const f of ["tagger.js", "registry.js"]) {
    const reach = walk(f);
    for (const b of banned) assert.ok(!reach.has(b), `${f} reaches ${b}`);
    const text = readFileSync(new URL(f, SRC), "utf8");
    assert.doesNotMatch(text, /env\.NEWS|\bfetch\(/, f);
  }
  const text = readFileSync(new URL("tagger.js", SRC), "utf8");
  assert.doesNotMatch(text, /OR REPLACE|REPLACE INTO/);
  for (const [name, sql] of Object.entries(T.SQL)) {
    const w = /^\s*(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(\w+)/i.exec(sql);
    if (w) assert.ok(["item_entities", "meta"].includes(w[2]), `${name} writes ${w[2]}`);
    assert.doesNotMatch(sql, /\bSET\s+(state|admit|ticker|released_at|grade_id|entity_key)\b/i, name);
  }
});

test("R-T8: tag_probe returns tags for synthetic and stored rows and writes nothing", async () => {
  // The admin route reads the bundled catalog: an own-lane key of it, whose ticker this registry does not name.
  const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
  const OWN_KEY = Object.keys(COVERED.sources).sort()[0], OWN_T = COVERED.sources[OWN_KEY];
  const env = await syncedEnv();
  env.DB.db.prepare(`INSERT INTO items (nm_rowid, source_key, ticker, url, title, nm_first_seen, ingested_at, state)
    VALUES (1, 'syn_a', 'TST', 'https://www.sec.gov/Archives/edgar/data/1010101/x.htm', 'Form 8-K', '2026-03-18T10:00:00Z', '2026-03-18T10:00:00Z', 'pending')`).run();
  const tables = ["item_entities", "meta", "audit_log", "items", "entities", "entity_ids", "registry_snapshots"];
  const before = Object.fromEntries(tables.map((t) => [t, env.DB.rows(`SELECT * FROM ${t}`)]));
  const seen = [];
  const raw = env.DB;
  env.DB = { db: raw.db, rows: (...a) => raw.rows(...a), batch: (s) => { seen.push("batch"); return raw.batch(s); }, prepare: (sql) => { seen.push(sql); return raw.prepare(sql); } };
  const r = await A.registryAdmin(env, { op: "tag_probe", rows: [
    { pipeline: "aux", source_key: "ia_media_tstwire", title: "Tstbig Robotics unveils a robot", url: "https://example.com/p/1" },
    { pipeline: "coverage", source_key: OWN_KEY, title: "Industry roundup" },
    { pipeline: "coverage", item_id: 1 },
  ] }, WHO);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(body.rows.map((x) => x.tags.map((t) => `${t.entity_key}:${t.role}:${t.method}`)),
    [["tstbig:mention:name"], [`${OWN_T}:publisher:own_lane`], ["TST:subject:cik"]]);
  assert.ok(body.rows.every((x) => x.tags.every((t) => typeof t.matched === "string" && /^[a-z_]+:/.test(t.matched))));
  assert.ok(!seen.includes("batch") && !seen.some((s) => /^\s*(INSERT|UPDATE|DELETE)/i.test(s)), seen.join("\n"));
  for (const t of tables) assert.deepEqual(env.DB.rows(`SELECT * FROM ${t}`), before[t], t);
  for (const bad of [{ rows: [] }, { rows: [{ pipeline: "x", source_key: "a", title: "b" }] }, { rows: [{ pipeline: "aux", title: "b" }] }, { rows: Array(51).fill({ pipeline: "aux", source_key: "a", title: "b" }) }]) {
    assert.equal((await A.registryAdmin(env, { op: "tag_probe", ...bad }, WHO)).status, 400);
  }
  assert.equal((await A.registryAdmin({ DB: zenithDb() }, { op: "tag_probe", rows: [{ pipeline: "aux", source_key: "a", title: "b" }] }, WHO)).status, 409);
});

test("R-T10: one-word names: a context term only next to its own source, a guarded token never, a camel token as written, a text_safe token anywhere", async () => {
  // Tstco is TST's one-word term (context class).
  assert.deepEqual(tagsOf(MEDIA("Drone tstco kills a deal"), "aux"), []);
  assert.deepEqual(tagsOf(MEDIA("Tstco Competition opens"), "aux"), []);
  assert.ok(tagsOf(cov("tstpartner_press", "Tstco Competition opens", { ticker: "TST", role: "relationship", affects: "TST" }), "coverage").includes("TST:mention:name"));
  // Tstrike is guarded: never by machine, even in TST's context.
  assert.ok(!tagsOf(cov("tstpartner_press", "Tstrike Competition opens", { ticker: "TST", role: "relationship", affects: "TST" }), "coverage").some((t) => t.startsWith("TST:mention")));
  // TstScope: case-exact anywhere.
  assert.deepEqual(tagsOf(MEDIA("TstScope images the coast"), "aux"), ["TST:mention:name"]);
  assert.deepEqual(tagsOf(MEDIA("tstscope images the coast"), "aux"), []);
  // A terms-derived one-word display name and a suffix-stripped legal name never match a media title.
  assert.deepEqual(tagsOf(MEDIA("Pentagon releases drone tstrategy"), "aux"), []);
  assert.deepEqual(tagsOf(MEDIA("Tstrive Health raises funds"), "aux"), []);
  // A text_safe override makes a one-word term match anywhere, as written.
  const env = await syncedEnv();
  const row = REG.ids.find((r) => r.kind === "term" && r.value === "Tstsolo");
  assert.deepEqual(tagsOf(MEDIA("Tstsolo opens a lane"), "aux"), []);
  await edit(env, { op: "text_safe", value: true, rows: [{ target_kind: "id", kind: row.kind, scope: row.scope, norm: row.norm, entity_key: row.entity_key, lens: row.lens }] });
  const r = await R.loadRegistry(env, { maxAgeMs: 0 });
  assert.deepEqual(tagsOf(MEDIA("Tstsolo opens a lane"), "aux", { reg: r }), ["ka_tstsolo_freight:mention:name"]);
  assert.deepEqual(tagsOf(MEDIA("tstsolo opens a lane"), "aux", { reg: r }), []);
});

test("R-T12: peers by name: a multi-word peer name anywhere; a one-word peer name only in its context", () => {
  assert.deepEqual(tagsOf(MEDIA("Tstbig Robotics unveils robot"), "aux"), ["tstbig:mention:name"]);
  assert.deepEqual(tagsOf(MEDIA("Tstwing flies a drone"), "aux"), []);
  const catalog = { ...CATALOG, aux: { ...CATALOG.aux, sources: { ...CATALOG.aux.sources,
    tstwing_rel: { entity: "tstwing_rel", name: "Tstwing partner mentions", status: "private", lane: "private_adjacent", coverage_subject: true, affects: ["TST"] },
    tstwing_news: { entity: "tstwing", name: "Tstwing", status: "private", lane: "private_adjacent" } } } };
  assert.deepEqual(tagsOf(aux("tstwing_news", "tstwing", "Tstwing flies a drone"), "aux", { catalog }), ["tstwing:subject:source"]);
  assert.deepEqual(tagsOf(aux("tstwing_rel", "tstwing_rel", "Tstwing flies a drone", { coverage_subject: 1, affects: "TST" }), "aux", { catalog }), ["TST:watch:filter"]);
});

// --- Routing parity and the register rules ----------------------------------------------------------------
const SYN_MATCH = { TST: { terms: ["Tstco", "Tst Auto"], accounts: ["Tstatlas Energy"] }, TS2: { terms: ["Tstwo Systems"], accounts: ["Tstmart"] } };
const SYN_NAMES = { TST: ["Tstco Innovation, Inc."], TS2: ["Tstwo Systems Inc."] };
const PAR_CATALOG = {
  covered: { tickers: ["TST", "TS2"], sources: { tst_news: "TST" }, counterparty: {
    syn_rival: { role: "rival", affects: ["TST", "TS2"] },
    syn_rel: { role: "relationship", affects: ["TST", "TS2"] },
    syn_tagged: { role: "relationship", affects: ["TST", "TS2"], tag_affects: true },
    syn_media: { role: "media", affects: ["TST", "TS2"] },
    syn_group: { role: "program", affects: ["TST", "TS2"], group_routed: true },
  } },
  aux: { sources: {
    syn_rival: { entity: "tstbig", name: "Tstbig Robotics", status: "public", lane: "public_adjacent" },
    syn_rel: { entity: "tstpartner", name: "Tstpartner Logistics", status: "private", lane: "private_adjacent" },
    syn_tagged: { entity: "tstpartner", name: "Tstpartner Logistics", status: "private", lane: "private_adjacent" },
    syn_media: { entity: "media_tstwire", name: "Tstwire", status: "media", lane: "media" },
    syn_group: { entity: "fedreg_tst", name: "Federal Register", status: "program", lane: "program", coverage_subject: true, affects: ["TST", "TS2"], group_routed: true },
  }, register_groups: { prog_tst_policy: { name: "Tst policy", affects: ["TS2", "TST"], from: "fedreg_tst" } } },
};

test("W-RA3-1: the tagger's routing subject equals ingest.js routeFor's on synthetic rows (media rows: none); tag_affects titles lose their tag", () => {
  const media = mediaMatch(SYN_MATCH, SYN_NAMES, {});
  const cases = [];
  for (const key of Object.keys(PAR_CATALOG.covered.counterparty)) {
    for (const title of ["Tstco signs a deal", "Tstwo Systems and Tstmart expand", "A plain headline", "[TS2] Tstco and Tstwo Systems", "[TST/TS2] news", "[XYZ] other",
      "Tstatlas Energy picks a vendor"]) {
      for (const url of ["https://example.com/r/1", "https://example.com/r/2#p3-g=prog_tst_policy", "https://example.com/r/3#x-g=prog_unknown"]) cases.push({ key, title, url });
    }
  }
  let compared = 0;
  for (const { key, title, url } of cases) {
    const cp = PAR_CATALOG.covered.counterparty[key];
    const route = routeFor({ title, url }, cp, SYN_MATCH, media, PAR_CATALOG.aux);
    const stored = { source_key: key, title, url, ticker: route?.ticker ?? null, role: route?.role ?? null, affects: route?.affects ?? null };
    assert.equal(T.routeSubject(stored, { catalog: PAR_CATALOG }), route?.role === "media" ? null : route?.ticker ?? null, `${key}: ${title} ${url}`);
    compared++;
  }
  assert.ok(compared >= 100);
  assert.equal(T.routeSubject({ source_key: "tst_news", title: "x", ticker: "TST" }, { catalog: PAR_CATALOG }), "TST");
  assert.equal(T.passTitle({ source_key: "syn_tagged", title: "[TST/TS2] Tstco news" }, { catalog: PAR_CATALOG }), "Tstco news");
  assert.equal(T.passTitle({ source_key: "syn_rel", title: "[TST] Tstco news" }, { catalog: PAR_CATALOG }), "[TST] Tstco news");
  // The stripped tag never becomes a name match; a media row gets no routing watch and no source subject.
  assert.ok(!tagsOf(cov("syn_tagged", "[TSTX] Partner note", { ticker: "TST", role: "relationship" }), "coverage", { catalog: PAR_CATALOG }).some((t) => t.startsWith("TSTX:")));
  assert.deepEqual(tagsOf(cov("syn_media", "A plain headline", { ticker: "TST", role: "media" }), "coverage", { catalog: PAR_CATALOG }), []);
});

test("W-RA3-2: a group-routed card (g=<group>) gives the group subject plus watch for the routed ticker and the register's feed entity", () => {
  const row = cov("syn_group", "Rule review concluded", { ticker: "TS2", role: "program", affects: "TS2,TST", url: "https://example.com/r/9#p3-g=prog_tst_policy" });
  // TS2 is both the routed ticker and a filter ticker: one watch tag (the first rule's method).
  assert.deepEqual(tagsOf(row, "coverage", { catalog: PAR_CATALOG }), ["TS2:watch:filter", "TST:watch:filter", "fedreg_tst:watch:group", "prog_tst_policy:subject:group"]);
  const plain = { ...PAR_CATALOG, aux: { ...PAR_CATALOG.aux, sources: { ...PAR_CATALOG.aux.sources, syn_group: { ...PAR_CATALOG.aux.sources.syn_group, coverage_subject: false } } } };
  assert.deepEqual(tagsOf(row, "coverage", { catalog: plain }), ["TS2:watch:route", "fedreg_tst:watch:group", "prog_tst_policy:subject:group"]);
  // An unknown group: no group subject (the row routed as before).
  const unknown = tagsOf({ ...row, url: "https://example.com/r/9#p3-g=prog_unknown" }, "coverage", { catalog: PAR_CATALOG });
  assert.ok(!unknown.some((t) => t.includes(":group")), unknown.join());
});

test("W-RA3-3: an FMCSA URL dot_number=<n> gives the USDOT holder as subject; a usdot_name never matches a title", () => {
  assert.deepEqual(tagsOf(aux("syn_fmcsa", "syn_fmcsa", "Inspection report", { url: "https://example.com/insp?dot_number=9000002&x=1" }), "aux"),
    ["syn_fmcsa:subject:source", "tstatlas:subject:usdot"]);
  assert.ok(tagsOf(cov("syn_x", "Inspection", { url: "https://example.com/insp?dot_number=9000001" }), "coverage").includes("TST:subject:usdot"));
  assert.deepEqual(tagsOf(cov("syn_x", "Inspection", { url: "https://example.com/insp?dot_number=90000021" }), "coverage"), []);
  assert.deepEqual(tagsOf(MEDIA("TSTATLAS FREIGHT LLC inspection"), "aux"), ["tstatlas:mention:name"], "the register name, not the usdot_name");
});

test("tagClass: one-word display and legal names are context-only; titleClass is unchanged for every other row", () => {
  assert.equal(T.tagClass({ kind: "display_name", value: "Tstwing", qualifier: {} }), "context");
  assert.equal(T.tagClass({ kind: "legal_name", value: "Tstrategy", qualifier: {} }), "context");
  assert.equal(T.tagClass({ kind: "display_name", value: "Tstwing", qualifier: { guard: true } }), null);
  assert.equal(T.tagClass({ kind: "display_name", value: "Tsb", qualifier: {} }), null);
  assert.equal(T.tagClass({ kind: "display_name", value: "Tstbig Robotics", qualifier: {} }), "anywhere");
  assert.equal(T.tagClass({ kind: "usdot_name", value: "TSTATLAS FREIGHT LLC", qualifier: {} }), null);
  assert.equal(T.tagClass({ kind: "term", value: "TstScope", qualifier: {} }), "exact");
});

test("tagBatch: an integer 1-500 as is, above 500 gives 500, anything else 200", () => {
  for (const [v, n] of [[undefined, 200], ["", 200], ["0", 200], ["-1", 200], ["abc", 200], ["2.5", 200], ["1", 1], ["200", 200], ["500", 500], ["600", 500]]) {
    assert.equal(T.tagBatch({ ENTITY_TAG_BATCH: v }), n, String(v));
  }
});
