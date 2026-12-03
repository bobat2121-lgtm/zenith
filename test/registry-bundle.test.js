// Phase 4 registry core: the loader's builder (scripts/registry-bundle.mjs) and the shared name
// normalizers (worker/src/entity-names.js). Synthetic inputs only (test/fixtures/registry/).
// R-B1 seeding, R-B2 privacy, R-B3 the strict sheet-trap rule, R-B4 merges, R-B5 guards and the
// text_safe report, R-N1 the register normalizer, W-RA2-6 (usdot_name never compiles), W-RA2-8
// (program, agency and feed entities), W-RA2-9 (the guard keys equal entity-check.js's), W-WN-1
// (a tag_affects counterparty, the wide-net drain shape, is a feed with no edges).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, mkdtempSync, cpSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as B from "../scripts/registry-bundle.mjs";
import { normalizeName, normalizeRegisterName, titleClass, idNorm, NAME_SUFFIXES, TITLE_KINDS } from "../worker/src/entity-names.js";
import { dedupeKey, LEGAL_SUFFIXES } from "../worker/src/lib.js";

const FIX = fileURLToPath(new URL("./fixtures/registry/", import.meta.url));
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const build = async (over = {}) => B.buildBundle({ pub: B.readPublic(join(FIX, "public")), nm: await B.readNm(join(FIX, "nm")), ...over });
const { bundle, report } = await build();
const ent = (k) => bundle.entities.find((e) => e.key === k);
const idsOf = (k, kind) => bundle.ids.filter((r) => r.entity_key === k && (!kind || r.kind === kind));
const edge = (from, kind, to) => bundle.edges.find((e) => e.from_key === from && e.kind === kind && e.to_key === to);

// A git checkout of the synthetic news-monitor tree in a temporary folder (the loader refuses a dirty tree).
function nmCheckout(edit = null) {
  const dir = mkdtempSync(join(tmpdir(), "zenith-nm-"));
  cpSync(join(FIX, "nm"), dir, { recursive: true });
  if (edit) edit(dir);
  const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...a], { stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "synthetic");
  return dir;
}

test("R-B1: seeding: keys, names, CIKs, scopes per kind, peers and aux keys, kinds", () => {
  assert.equal(bundle.format, 2);
  assert.match(bundle.version, /^reg-[0-9a-f]{12}$/);
  assert.deepEqual(bundle.seed.scopes, ["seed:shared", "seed:u1"]);
  // Covered: key = ticker; legal name from name:, else a display name from the first term.
  assert.equal(ent("TST").ticker, "TST");
  assert.equal(idsOf("TST", "legal_name")[0].value, "Tstco Innovation, Inc.");
  assert.deepEqual(idsOf("TSTY", "display_name").map((r) => [r.value, r.qualifier.from, r.lens]), [["Tstrategy", "terms", "shared"]]);
  // CIK from a filer: comment, a filer_type: line and a cik: line, zero-padded to 10.
  assert.equal(idsOf("TST", "cik")[0].norm, "0001010101");
  assert.equal(idsOf("TSTY", "cik")[0].norm, "0002020202");
  assert.equal(idsOf("TSTX", "cik")[0].norm, "0000000303");
  // Dedupe on (kind, scope, norm, entity, lens) with the raw spellings kept.
  assert.deepEqual(idsOf("TSTY", "term")[0].qualifier.spellings, ["Tstrategy", "Tstrategy Holdings"]);
  // Scope per kind; sheet rows carry the universe lens.
  for (const r of bundle.ids) {
    if (["ticker", "cik", "uei", "usdot", "usdot_name", "legal_name", "display_name", "alias", "term"].includes(r.kind)) assert.equal(r.scope, "any", r.kind);
    if (r.kind === "lda_id") assert.equal(r.scope, "lda");
    if (r.kind === "trap_note") assert.equal(r.scope, "title");
    if (r.kind === "term" || r.kind === "trap_note") assert.equal(r.lens, "u1");
    if (r.lens === "u1") assert.ok(r.origin.startsWith("seed:u1:"), r.origin);
    else assert.ok(r.origin.startsWith("seed:shared:"), r.origin);
  }
  // A coverage-subject source of a peer leaves the entity a company; *_rel and feed names are feeds.
  assert.equal(ent("tstpeer").kind, "company");
  assert.equal(ent("tstpeer").ticker, "TSP");
  assert.equal(ent("tst_rel").kind, "feed");
  assert.equal(ent("fpds").kind, "feed");
  assert.equal(ent("fedreg_tst").kind, "feed");
  assert.equal(ent("media_tstwire").kind, "media");
  // Peers and aux keys are the entity keys; a peer's display name drops the parenthetical.
  assert.equal(idsOf("tstbig", "display_name")[0].value, "Tstbig Robotics");
  assert.equal(ent("tstbig").ticker, "TSB");
  // No coverage role in a shared table; membership is per universe.
  assert.ok(bundle.entities.every((e) => !["covered", "key_account", "filter"].includes(e.status)));
  assert.ok(bundle.members.some((m) => m.universe_id === "u1" && m.entity_key === "TST" && m.role === "covered"));
  assert.ok(bundle.members.every((m) => m.origin.startsWith("seed:u1:")));
  assert.ok(bundle.edges.every((e) => e.universe_id === "u1" && e.origin.startsWith("seed:u1:")));
  // Peers read through, with the U+2212 direction made "-"; the why stays in the edge evidence.
  assert.equal(edge("TS2", "peer", "tstbig").direction, "-");
  assert.equal(edge("TST", "peer", "tstbig").evidence[0].why, "synthetic why one");
  assert.ok(edge("TST", "rival", "tstbig") && edge("TS2", "rival", "tstpeer"));
  assert.ok(edge("TST", "relationship", "tstpartner"), "covered.json counterparty role");
  // Register ids and names (shared lens), the FPDS UEI, Legistar clients and the watch edges.
  assert.deepEqual(idsOf("TST", "lda_id").map((r) => r.norm).sort(), ["90001", "90002"]);
  assert.deepEqual(idsOf("TST", "register_name").map((r) => r.scope).sort(), ["lda", "lda", "txdmv"]);
  assert.equal(idsOf("TST", "uei")[0].qualifier.source_key, "fpds_tst");
  assert.equal(idsOf("legistar_tstcity", "legistar_client")[0].value, "tstcity");
  assert.equal(idsOf("legistar_fanout", "legistar_client")[0].value, "tstvillage");
  assert.ok(edge("TST", "watch", "tstatlas") && edge("TS2", "watch", "tstbot"));
  assert.ok(edge("TST", "customer", "tstatlas") && edge("TST", "rival", "tstbot"), "FMCSA watch set as data");
  // Register traps: the generated list (it holds the hand-written ones), shared lens.
  const traps = bundle.ids.filter((r) => r.kind === "negative_alias" && r.lens === "shared");
  assert.deepEqual(traps.map((r) => r.scope).sort(), ["any", "lda", "txdmv"]);
  assert.equal(traps.find((r) => r.scope === "txdmv").qualifier.also_entity, "tstbot");
  // nm_sha covers exactly the files listed in nm_inputs.
  assert.deepEqual(bundle.seed.nm_inputs, ["src/gov-channel-sources.js", "src/legistar-clients.js", "src/register-ids.js", "src/register-sources.js", "src/register-traps.generated.js"]);
  assert.match(bundle.seed.nm_sha, /^[0-9a-f]{64}$/);
});

test("R-B1: the build is deterministic and counts by table and kind", async () => {
  const again = await build();
  assert.equal(again.bundle.version, bundle.version);
  const c = B.countsOf(bundle);
  assert.equal(c.universe_entities.covered, 4);
  assert.ok(c.entity_ids["term/any/u1"] > 0 && c.entity_edges.peer === 3);
});

test("R-B2: privacy: --out or --token-file inside the repo, or a dirty --nm tree, exits 2 before any read", async () => {
  const reads = [];
  const io = { readFileSync: (...a) => { reads.push(a[0]); return readFileSync(...a); }, log: () => {}, err: () => {} };
  const outside = mkdtempSync(join(tmpdir(), "zenith-out-"));
  // Tripwires: any read of the inputs throws (not a Refusal, so main rejects): --root names no
  // folder, and the clean --nm checkout holds a module that does not parse.
  const BROKEN = "export const = ;\n";
  const noRoot = join(outside, "no-such-root");
  const trap = nmCheckout((dir) => writeFileSync(join(dir, "src", "register-sources.js"), BROKEN));
  await assert.rejects(B.main(["--nm", trap, "--root", noRoot, "--out", join(outside, "b.json")], io), "the tripwire is live");
  await assert.rejects(B.main(["--nm", trap, "--root", join(FIX, "public"), "--out", join(outside, "b.json")], io), "the nm tripwire is live");
  assert.equal(await B.main(["--nm", trap, "--root", noRoot, "--out", join(ROOT, "bundle.json")], io), 2);
  assert.equal(await B.main(["--nm", trap, "--root", noRoot, "--out", join(outside, "b.json"), "--post", "https://zenith.test", "--token-file", join(ROOT, "t.txt"), "--dry-run"], io), 2);
  assert.deepEqual(reads, []);
  assert.ok(!existsSync(join(ROOT, "bundle.json")));
  const nm = nmCheckout();
  writeFileSync(join(nm, "src", "register-sources.js"), BROKEN);
  assert.equal(await B.main(["--nm", nm, "--root", noRoot, "--out", join(outside, "b.json")], io), 2);
  assert.deepEqual(reads, []);
  rmSync(nm, { recursive: true, force: true });
  rmSync(trap, { recursive: true, force: true });
});

test("R-B2: a name hashing to a person-name hash refuses the build; the token is never printed", async () => {
  const nm = await B.readNm(join(FIX, "nm"));
  const tampered = { ...nm, REGISTER_ENTITIES: { ...nm.REGISTER_ENTITIES, tstbot: { ...nm.REGISTER_ENTITIES.tstbot, txdmv: { names: [{ name: "Tstperson Synthname" }] } } } };
  assert.equal(createHash("sha256").update(normalizeRegisterName("Tstperson Synthname").full).digest("hex"), nm.PERSON_NAME_HASHES[0]);
  await assert.rejects(B.buildBundle({ pub: B.readPublic(join(FIX, "public")), nm: tampered }), B.Refusal);
  // The CLI with a fake server: the token reaches the request header only.
  const dir = mkdtempSync(join(tmpdir(), "zenith-cli-"));
  const token = "syn-token-" + "x".repeat(30);
  writeFileSync(join(dir, "token.txt"), token);
  const lines = [];
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization, op: JSON.parse(init.body).op });
    const b = JSON.parse(init.body).bundle;
    return new Response(JSON.stringify({ ok: true, bundle_version: b.version, would_insert: {}, would_retire: {}, version: "reg-000000000000", wrote: true }), { status: 200 });
  };
  const nmDir = nmCheckout();
  const code = await B.main(["--nm", nmDir, "--root", join(FIX, "public"), "--out", join(dir, "out"), "--post", "https://zenith.test", "--token-file", join(dir, "token.txt"), "--apply"],
    { fetch, log: (s) => lines.push(s), err: (s) => lines.push(s) });
  assert.equal(code, 0, lines.join("\n"));
  assert.deepEqual(calls.map((c) => c.op), ["dry_run", "sync"]);
  assert.ok(calls.every((c) => c.auth === `Bearer ${token}` && c.url === "https://zenith.test/v1/admin/registry"));
  assert.ok(!lines.join("\n").includes(token));
  assert.ok(readdirSync(join(dir, "out")).some((f) => /^reg-[0-9a-f]{12}\.json$/.test(f)));
  rmSync(nmDir, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

test("R-B2: no fixture holds a 12-character upper-case UEI-shaped token other than TESTUEI", () => {
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  for (const f of walk(FIX)) {
    for (const m of readFileSync(f, "utf8").matchAll(/(?<![A-Za-z0-9])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{12}(?![A-Za-z0-9])/g)) {
      assert.ok(m[0].startsWith("TESTUEI"), `${f}: ${m[0]}`);
    }
  }
});

test("R-B3: the strict sheet-trap rule: only off_entity, reject-list and owner entries become negative aliases", () => {
  const neg = bundle.ids.filter((r) => r.kind === "negative_alias" && r.lens === "u1").map((r) => [r.value, r.entity_key, r.scope]).sort();
  assert.deepEqual(neg, [
    ["Tstatlas Air", "tstatlas", "title"], ["Tstatlas Cargo", "tstatlas", "title"], ["Tstatlas Copco", "tstatlas", "title"],
    ["Tstco Flight Sciences", "TST", "title"], ["Tstother Robotics", "TST", "title"],
  ]);
  const notes = bundle.ids.filter((r) => r.kind === "trap_note").map((r) => r.value).sort();
  assert.deepEqual(notes, ["TSTX Tstfund Holdings", "Tstbig Robotics Tstatlas", "Tstco Partners: Synthetic Fund", "Tstco annual report",
    "Tstguard Systems Ltd", "Tstprod|Tstprod Two|Tstprod Three"]);
  assert.deepEqual(report.traps.excluded.map((x) => x.why).sort(), ["covered ticker", "names another entity", "punctuation"]);
});

test("R-B4: merges, one case per shape, and nothing else merges", () => {
  const m = report.merges.map((x) => `${x.rule}:${x.from}->${x.into}`).sort();
  assert.deepEqual(m, [
    "a:tsb->tstbig", "b:tst_peer->tstpeer", "c:Tstco Innovation->TST", "d:Tstdrone Dominance Office->ka_tstdrone_dominance_program",
    "e:Tstatlas Energy Solutions->tstatlas", "e:Tstbig Robotics->tstbig", "e:Tstbot Auto->tstbot", "e:Tstmart->tstmart",
  ]);
  assert.equal(ent("tsb").same_as, "tstbig");
  assert.equal(ent("tst_peer").same_as, "tstpeer");
  // A key-account program that shares a covered company's sheet term stays its own entity.
  assert.equal(ent("ka_tstprogram_alpha").kind, "program");
  assert.ok(edge("TST", "program", "ka_tstprogram_alpha"));
  // Merged accounts are edges to the target; (d) gives one entity for two tickers.
  assert.ok(edge("TS2", "customer", "TST") && edge("TST", "customer", "tstatlas") && edge("TS2", "customer", "tstbot"));
  assert.ok(edge("TST", "program", "ka_tstdrone_dominance_program") && edge("TS2", "customer", "ka_tstdrone_dominance_program"));
  assert.ok(!ent("ka_tstdrone_dominance_office") && !ent("ka_tstmart") && !ent("ka_tstco_innovation"));
});

test("R-B5: guards and the text_safe report", () => {
  const term = (v) => idsOf("TST").find((r) => (r.kind === "term" || r.kind === "alias") && r.value === v);
  assert.equal(term("Tstrike").qualifier.guard, true, "aliases_need_context guards a term sheetTerms returns");
  assert.equal(term("Tstatlas").qualifier.guard, true);
  assert.equal(term("Tstway").qualifier.guard, true);
  assert.equal(term("TstScope").qualifier.guard, undefined);
  assert.equal(report.guards.TST, 4);
  assert.equal(titleClass(term("Tstrike")), null, "a guarded row never compiles");
  const cands = report.text_safe.map((c) => `${c.entity}:${c.value}`);
  assert.ok(cands.includes("TSTX:Tstrive") && cands.includes("tstmart:Tstmart"));
  assert.ok(!cands.some((c) => c.endsWith(":Tstrike") || c.endsWith(":TstScope")), "guarded and camel tokens are not candidates");
  const hits = B.corpusHits(report.text_safe, ["Tstrive Health raises funds", "tstrive again", "Tstmart opens", "unrelated"]);
  assert.equal(hits.find((c) => c.value === "Tstrive").hits, 2);
  assert.equal(hits.find((c) => c.value === "Tstmart").hits, 1);
});

test("R-N1: the register normalizer on synthetic strings (and news-monitor's own when NEWS_MONITOR_REPO is set)", async () => {
  const cases = {
    "Tstco Innovation, Inc.": ["TSTCO INNOVATION INC", []],
    "Tstco & Sons d/b/a Tstfresh": ["TSTCO AND SONS D B A TSTFRESH", ["TSTCO AND SONS", "TSTFRESH"]],
    "Tstco (f/k/a Tstold Inc.)": ["TSTCO F K A TSTOLD INC", ["TSTCO", "TSTOLD INC"]],
    "Tstco (formerly known as Tstold)": ["TSTCO FORMERLY KNOWN AS TSTOLD", ["TSTCO", "TSTOLD"]],
    "Tstlaw LLP on behalf of Tstclient Corp": ["TSTLAW LLP ON BEHALF OF TSTCLIENT CORP", ["TSTCLIENT CORP"]],
    "Tstné   O’Tstco": ["TSTNE OTSTCO", []],
    "  tst-co; inc: \"x\"  ": ["TST CO INC X", []],
  };
  for (const [raw, [full, parts]] of Object.entries(cases)) assert.deepEqual(normalizeRegisterName(raw), { full, parts }, raw);
  const many = ["Tst", "TST AUTO TX INC.", "Tstco, L.L.C.", "Tst/Co", "Tst - Co", "tst (tx)", "Tstco DBA Tstbrand", "Tstco O/B/O Tstparent",
    "Tstco OBO Tstparent", "Tstco (FKA Tstold)", "Tstçø", "Tst & Tst", "Tst's", "TST.CO", "Tst:Co", "Tst;Co", "\"Tst\"", "Tst  Co", "tst\tco",
    "Tstco (formerly Tstold)", "Tstco Inc d/b/a Tstfresh LLC", "Tstbot Auto TX Inc.", "TSTCO FLIGHT SCIENCES", "Tstatlas Freight LLC",
    "Tst co", "TST CO", "Tst-Co Inc", "x".repeat(600), "", "Tstñ Tstü", "Tst ON BEHALF OF Tst2", "Tst (f/k/a Tst2) Holdings", "Tst ()", "Tst 1", "1 Tst"];
  for (const s of many) {
    const r = normalizeRegisterName(s);
    assert.ok(r.full.length <= 500 && !/[.,;:"()/-]/.test(r.full) && r.full === r.full.toUpperCase(), s);
  }
  assert.ok(Object.keys(cases).length + many.length >= 40);
  if (!process.env.NEWS_MONITOR_REPO) return;
  const nm = await import(new URL(`file:///${join(process.env.NEWS_MONITOR_REPO, "src", "register-ids.js").replace(/\\/g, "/")}`).href);
  for (const s of [...Object.keys(cases), ...many]) assert.deepEqual(normalizeRegisterName(s), nm.normalizeRegisterName(s), s);
});

test("normalizeName is lib.js dedupeKey, with the same legal suffixes", () => {
  assert.deepEqual(NAME_SUFFIXES, LEGAL_SUFFIXES);
  for (const s of ["Tstco Inc.", "Tstrive, Inc.", "Tstco Holdings Ltd", "Tst (TST) Robotics", "Tstné Co", "Inc", "Tst-Co LLC", "Tstco's Parts", "Tst & Sons plc"]) {
    assert.equal(normalizeName(s), dedupeKey(s), s);
  }
  assert.equal(idNorm("cik", "1828"), "0000001828");
  assert.equal(idNorm("uei", " testuei00001 "), "TESTUEI00001");
});

test("W-RA2-6: usdot_name ids are stored and never reach the compiled title pass", () => {
  const rows = bundle.ids.filter((r) => r.kind === "usdot_name");
  assert.equal(rows.length, 2);
  assert.ok(!TITLE_KINDS.includes("usdot_name"));
  for (const r of rows) assert.equal(titleClass(r), null);
  for (const r of bundle.ids) if (titleClass(r) != null) assert.ok(TITLE_KINDS.includes(r.kind), r.kind);
  for (const kind of ["usdot", "uei", "cik", "lda_id", "negative_alias", "trap_note", "ticker"]) {
    assert.ok(bundle.ids.filter((r) => r.kind === kind).every((r) => titleClass(r) === null), kind);
  }
});

test("W-RA2-8: program entities and edges from register groups, agency councils, feed registers", () => {
  assert.equal(ent("prog_tst_policy").kind, "program");
  assert.ok(edge("TST", "program", "prog_tst_policy") && edge("TS2", "program", "prog_tst_policy"));
  assert.deepEqual(edge("TST", "program", "prog_tst_policy").evidence, [{ basis: "aux-sources.json register_groups" }]);
  assert.equal(ent("legistar_tstcity").kind, "agency");
  for (const k of ["txdmv_av", "legistar_fanout", "fpds"]) assert.equal(ent(k).kind, "feed", k);
});

test("feed words: every aux entity whose name holds one is a feed or listed in NOT_FEED (fixtures and the real catalog)", async () => {
  const real = await B.buildBundle({ pub: B.readPublic(ROOT), nm: await B.readNm(join(FIX, "nm")) });
  for (const b of [bundle, real.bundle]) {
    for (const e of b.entities) {
      if (!B.FEED_WORDS.test(e.name) || !b.members.some((m) => m.entity_key === e.key && m.role === "aux")) continue;
      assert.ok(e.kind === "feed" || B.NOT_FEED.includes(e.key), e.key);
    }
  }
});

test("W-WN-1: a tag_affects counterparty (a wide-net drain) is a feed with no counterparty edges, keyed on the flag (fixtures and the real catalog)", async () => {
  const pub = B.readPublic(join(FIX, "public"));
  const tickers = ["TST", "TS2"];
  const drain = (entity, name, role, flag) => {
    pub.covered.counterparty[entity] = { role, affects: tickers, ...(flag ? { tag_affects: true } : {}) };
    pub.aux.sources[entity] = { entity, name, status: "program", lane: "strategic_noncompany", coverage_subject: true, affects: tickers, ...(flag ? { tag_affects: true } : {}) };
  };
  drain("tst_drain_covered", "Synthetic drain, covered names (via a test index)", "relationship", true);
  drain("tst_drain_rivals", "Synthetic drain, rivals (via a test index)", "rival", true);
  drain("tst_drain_untagged", "Synthetic drain, untagged (via a test index)", "relationship", false);
  assert.deepEqual([...B.tagFeedEntities(pub)].sort(), ["tst_drain_covered", "tst_drain_rivals"]);
  const { bundle: b } = await B.buildBundle({ pub, nm: await B.readNm(join(FIX, "nm")) });
  const e = (k) => b.entities.find((x) => x.key === k);
  for (const k of ["tst_drain_covered", "tst_drain_rivals"]) {
    assert.deepEqual([e(k).kind, e(k).ticker], ["feed", null], k);
    assert.ok(!b.edges.some((x) => x.to_key === k || x.from_key === k), `${k}: no edge`);
    assert.ok(!b.ids.some((r) => r.entity_key === k), `${k}: no name id`);
    assert.ok(b.members.some((m) => m.entity_key === k && m.role === "aux"), `${k}: still an aux member`);
  }
  // The same entry without the flag keeps today's rule: a program with an edge from every affected ticker.
  assert.equal(e("tst_drain_untagged").kind, "program");
  for (const t of tickers) assert.ok(b.edges.some((x) => x.from_key === t && x.kind === "relationship" && x.to_key === "tst_drain_untagged"), t);
  // Every other entity and edge is the plain fixture bundle's.
  const added = new Set(["tst_drain_covered", "tst_drain_rivals", "tst_drain_untagged"]);
  assert.deepEqual(b.entities.filter((x) => !added.has(x.key)), bundle.entities);
  assert.deepEqual(b.edges.filter((x) => !added.has(x.to_key)), bundle.edges);
  // The bundled catalog: every tag_affects entity is a feed and nothing points to it.
  const realPub = B.readPublic(ROOT);
  const real = (await B.buildBundle({ pub: realPub, nm: await B.readNm(join(FIX, "nm")) })).bundle;
  const tagged = B.tagFeedEntities(realPub);
  assert.ok(tagged.size >= 1, "the catalog has tag_affects sources");
  for (const k of tagged) {
    assert.equal(real.entities.find((x) => x.key === k)?.kind, "feed", k);
    assert.ok(!real.edges.some((x) => x.to_key === k), `${k}: no edge`);
  }
});

test("W-RA2-9: the bundle's GUARD_KEYS copy equals entity-check.js's private literal", () => {
  const text = readFileSync(new URL("../worker/src/entity-check.js", import.meta.url), "utf8");
  const m = /^const GUARD_KEYS = (\[[^\]]*\]);$/m.exec(text);
  assert.ok(m, "entity-check.js keeps its GUARD_KEYS literal");
  assert.deepEqual(JSON.parse(m[1]), B.GUARD_KEYS);
});
