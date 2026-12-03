// Phase 4 registry core: the registry mirrors the routing data, and no routing reads it (A-O5:
// routing moves onto the registry in phase 6). The public files of this repo (rubric, covered.json,
// aux-sources.json) are read as they are; the news-monitor side is the synthetic tree under
// test/fixtures/registry/nm. Nothing private is read or written.
// R-P1 coveredTicker parity, R-P2 own-lane sources, R-P3 aux routing, R-P4 counterparty routing.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hookJsonImports, zenithDb, TOKENS } from "./helpers/worker-env.js";
import * as B from "../scripts/registry-bundle.mjs";

hookJsonImports();
const A = await import("../worker/src/registry-admin.js");
const { loadRegistry } = await import("../worker/src/registry.js");
const { coveredTicker } = await import("../worker/src/lib.js");
const { auxRoute } = await import("../worker/src/aux-route.js");
const { COVERED_NAMES } = await import("../worker/src/rubric.generated.js");
const { default: COVERED } = await import("../worker/src/covered.json", { with: { type: "json" } });
const { default: AUX } = await import("../worker/src/aux-sources.json", { with: { type: "json" } });
const { default: PEERS } = await import("../rubric/peers.json", { with: { type: "json" } });
const { default: KA } = await import("../rubric/key-accounts.json", { with: { type: "json" } });

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIX = fileURLToPath(new URL("./fixtures/registry/", import.meta.url));
const { bundle } = await B.buildBundle({ pub: B.readPublic(ROOT), nm: await B.readNm(join(FIX, "nm")) });
const env = { DB: zenithDb(), ...TOKENS };
const sync = await A.registryAdmin(env, { op: "sync", bundle }, { actor: "admin", via: "token", request_id: null });
const synced = await sync.json();
const reg = await loadRegistry(env, { maxAgeMs: 0 });

test("the repo's own files make a bundle that validates and syncs with parity ok", () => {
  assert.equal(sync.status, 200, JSON.stringify(synced).slice(0, 300));
  assert.equal(synced.parity, "ok", JSON.stringify(synced.parity_diffs));
  assert.ok(reg && reg.version === synced.version);
});

test("R-P1: registry coveredTicker equals lib.js coveredTicker for every covered, peer, key-account and company_names name", () => {
  const names = new Set();
  for (const [t, list] of Object.entries(COVERED_NAMES)) { names.add(t); for (const n of list) names.add(n); }
  for (const p of PEERS) names.add(p.name);
  for (const [t, list] of Object.entries(KA)) {
    if (Array.isArray(list)) for (const a of list) { names.add(a.name); for (const term of a.terms || []) names.add(term); }
    else if (t === "company_names") for (const l of Object.values(list)) for (const n of l) names.add(n);
  }
  let hits = 0;
  for (const n of names) {
    const want = coveredTicker(n);
    if (want) hits++;
    assert.equal(reg.coveredTicker(n), want, n);
  }
  assert.ok(hits >= COVERED.tickers.length);
});

test("R-P2: every own-lane source's ticker is a covered member of the registry", () => {
  const covered = new Set(reg.members("covered").map((m) => m.entity_key));
  assert.deepEqual([...covered].sort(), [...COVERED.tickers].sort());
  for (const [key, t] of Object.entries(COVERED.sources)) {
    assert.ok(covered.has(t), key);
    assert.equal(reg.entity(t).kind, "company");
  }
});

test("R-P3: every static aux source routes to a registry entity; runtime forms of its key route to the same one", () => {
  const aux = new Set(reg.members("aux").map((m) => m.entity_key));
  for (const key of Object.keys(AUX.sources)) {
    const r = auxRoute(key);
    assert.ok(r && reg.entities.has(r.entity_key), key);
    assert.ok(aux.has(r.entity_key), key);
    for (const rt of [`ia_${r.entity_key}`, `managed_${r.entity_key}_news`]) {
      const x = auxRoute(rt);
      if (x) assert.equal(reg.entity(x.entity_key)?.key ?? null, reg.entity(r.entity_key).key, rt);
    }
  }
  // A coverage-subject source keeps its entity's real kind; filter-ness stays a property of the source.
  for (const [key, s] of Object.entries(AUX.sources)) if (s.coverage_subject) assert.ok(["company", "program", "feed", "agency"].includes(reg.entity(s.entity).kind), key);
  for (const g of Object.keys(AUX.register_groups || {})) assert.equal(reg.entity(g).kind, "program", g);
});

test("R-P4: every counterparty source has an edge of its role from each covered ticker it affects; a tag_affects drain is a feed with none", () => {
  let drains = 0;
  for (const [key, cp] of Object.entries(COVERED.counterparty)) {
    const ent = AUX.sources[key]?.entity ?? key;
    for (const t of cp.affects || []) {
      if (!COVERED.tickers.includes(t) || !reg.entities.has(ent)) continue;
      // Phase 5 (wide net): keyed on the flag (scripts/registry-bundle.mjs tagFeedEntities, relations.js competitorsOf).
      if (cp.tag_affects === true) { assert.ok(!reg.edges(t).some((e) => e.to_key === ent), `${key} ${t}`); continue; }
      assert.ok(reg.edges(t).some((e) => e.to_key === ent && e.kind === (A.EDGE_KINDS.includes(cp.role) ? cp.role : "relationship")), `${key} ${t}`);
    }
    if (cp.tag_affects === true) { drains++; assert.equal(reg.entity(ent).kind, "feed", key); }
  }
  assert.ok(drains >= 1, "the catalog has tag_affects drains");
});
