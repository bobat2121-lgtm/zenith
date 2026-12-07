import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { phraseRegex, routeCounterparty } from "../worker/src/lib.js";
import { MATCH } from "../worker/src/rubric.generated.js";

const covered = JSON.parse(readFileSync(new URL("../worker/src/covered.json", import.meta.url), "utf8"));

test("phrases match whole words, case-insensitively", () => {
  const re = phraseRegex(["Axon", "$SERV", "Merlin Labs, Inc."]);
  assert.ok(re.test("AXON wins Phoenix body-camera deal"));
  assert.ok(!re.test("Axonics reports quarterly results"));
  assert.ok(re.test("Shares of $SERV jump"));
  assert.ok(re.test("merlin labs, inc. files S-1"));
  assert.equal(phraseRegex([]), null);
  assert.equal(phraseRegex(["ab"]), null, "phrases under 3 characters are ignored");
});

test("rival items need the covered company or a key account in the title", () => {
  const match = { AUR: { terms: ["Aurora Innovation"], accounts: ["Hirschbach", "Werner"] }, KDK: { terms: ["Kodiak AI"], accounts: ["IKEA"] } };
  const rival = { role: "rival", affects: ["AUR", "KDK"] };
  assert.deepEqual(routeCounterparty("Bot Auto raises Series B", rival, match),
    { ticker: "AUR", role: "rival", affects: "AUR,KDK", skip: "rival_no_key_account" });
  const ikea = routeCounterparty("Bot Auto signs IKEA for driverless lanes", rival, match);
  assert.equal(ikea.ticker, "KDK");
  assert.equal(ikea.skip, null);
  assert.equal(routeCounterparty("Werner picks Bot Auto", rival, match).ticker, "AUR");
});

test("customer, relationship and index items are always queued", () => {
  const match = { SYM: { terms: ["Symbotic"], accounts: ["Albertsons"] } };
  for (const role of ["customer", "relationship", "program", "index_event"]) {
    const r = routeCounterparty("Albertsons opens a new distribution center", { role, affects: ["SYM"] }, match);
    assert.equal(r.skip, null, role);
    assert.equal(r.ticker, "SYM");
  }
});

test("tickers outside coverage are dropped from affects", () => {
  const match = { EVLV: { terms: ["Evolv Technologies"], accounts: [] } };
  assert.equal(routeCounterparty("x", { role: "rival", affects: ["SSTI"] }, match), null);
  assert.equal(routeCounterparty("x", { role: "customer", affects: ["SSTI", "EVLV"] }, match).affects, "EVLV");
});

// Phase 0 nm-sources (plans/phase0-build-spec.md Appendix C section 1.3a):
// news-monitor's matcher prefix, e.g. Legistar's "[SERV] " or "[AXON] (Flock/ALPR,
// rival) ", leads the title. Synthetic titles in the news-monitor format.
test("a leading [T] tag in affects decides when no company or key account matches; a company name still wins; a tag outside affects is ignored", () => {
  const council = { role: "customer", affects: ["AXON", "SERV", "EVLV", "XTRAF"] };
  const t = (title, cp = council) => routeCounterparty(title, cp, MATCH)?.ticker;
  assert.equal(t("[SERV] Testville City Council 26-1: personal delivery device rules — In Committee"), "SERV");
  assert.equal(t("[AXON] (Flock/ALPR, rival) Testville City Council 26-2: remove the Flock license plate readers — Introduced"), "AXON");
  assert.equal(t("[SERV] Testville City Council 26-3: Axon Enterprise, Inc. body-worn camera contract — Introduced"), "AXON", "a company name wins");
  assert.equal(t("[EVLV/XTRAF] Testville City Council 26-4: weapons screening at the arena — Introduced"), "EVLV", "first tag in affects");
  assert.equal(t("[ZZZZ] Testville City Council 26-5: sidewalk rules — Introduced"), "AXON", "a tag outside affects: affects[0]");
  assert.equal(t("Testville City Council 26-6: [SERV] sidewalk rules — Introduced"), "AXON", "only a leading tag counts");
  assert.equal(t("[SERV] Testville City Council 26-7: rules", { role: "customer", affects: ["AXON", "EVLV"] }), "AXON", "SERV is not in affects");
  // Federal Register space rules (affects PL, SATL): a named-company prefix or the first affected ticker.
  const space = { role: "program", affects: ["PL", "SATL"] };
  assert.equal(t("[SATL] Federal Register FCC Proposed Rule: Testsat earth-station licensing — Proposed rule.", space), "SATL");
  assert.equal(t("Federal Register FCC Proposed Rule: Testsat earth-station licensing — Proposed rule.", space), "PL");
  // The rival skip rule is unchanged: a tag is not a company or key-account match.
  const rival = routeCounterparty("[SERV] Testbot launches a sidewalk robot", { role: "rival", affects: ["AXON", "SERV"] }, MATCH);
  assert.deepEqual([rival.ticker, rival.skip], ["SERV", "rival_no_key_account"]);
});

test("covered.json counterparty map only names covered tickers and polled roles", () => {
  const roles = new Set(["relationship", "customer", "program", "rival", "index_event"]);
  for (const [key, cp] of Object.entries(covered.counterparty || {})) {
    assert.ok(roles.has(cp.role), `${key} role ${cp.role}`);
    assert.ok(cp.affects.length, `${key} affects`);
    for (const t of cp.affects) assert.ok(covered.tickers.includes(t), `${key} affects uncovered ${t}`);
    assert.ok(!covered.sources[key], `${key} is also a covered source`);
  }
  assert.ok(!covered.tickers.includes("SSTI") && !covered.tickers.includes("REKR"), "SSTI and REKR left coverage on 2026-11-20");
});

// Key accounts come from the sheet, or from due diligence (an entry with a
// source field, e.g. "dd-2026-11-23"), which need not appear in the sheet.
const keyAccounts = JSON.parse(readFileSync(new URL("../rubric/key-accounts.json", import.meta.url), "utf8"));
const ACCOUNT_KINDS = new Set(["customer", "program", "channel_partner", "partner"]);

// A covered ticker with no sheet yet (rubric/companies/<T>.md) adds nothing to MATCH: buildMatch skips it.
const hasSheet = (t) => existsSync(new URL(`../rubric/companies/${t}.md`, import.meta.url));

test("every covered ticker with a sheet has match terms, and key accounts come from its sheet or carry a source", () => {
  for (const t of covered.tickers.filter((x) => !hasSheet(x))) assert.equal(MATCH[t], undefined, `${t} has no sheet and no match entry`);
  for (const t of covered.tickers.filter(hasSheet)) {
    assert.ok(MATCH[t]?.terms.length, `${t} has sheet terms`);
    const sheet = readFileSync(new URL(`../rubric/companies/${t}.md`, import.meta.url), "utf8").toLowerCase();
    for (const a of keyAccounts[t] || []) {
      if (a.source) continue;
      for (const term of a.terms) {
        if (term.length >= 3) assert.ok(sheet.includes(term.toLowerCase()), `${t} key account "${term}" appears in its sheet`);
      }
    }
    for (const a of MATCH[t].accounts) assert.ok((keyAccounts[t] || []).some((e) => e.terms.includes(a)), `${t} account "${a}" is in key-accounts.json`);
  }
});

test("key-account entries have a known kind, terms, and only the due-diligence source", () => {
  for (const [t, list] of Object.entries(keyAccounts)) {
    if (t.startsWith("_") || t === "company_names") continue;
    assert.ok(covered.tickers.includes(t), `${t} is covered`);
    for (const a of list) {
      assert.ok(ACCOUNT_KINDS.has(a.kind), `${t} ${a.name} kind ${a.kind}`);
      assert.ok(a.name && a.terms.length, `${t} ${a.name} has terms`);
      if ("source" in a) assert.equal(a.source, "dd-2026-11-23", `${t} ${a.name} source`);
    }
  }
});

test("due-diligence key accounts reach the match for the 8 tickers (Z12)", () => {
  for (const t of ["ASST", "AXON", "GRRR", "MSTR", "ONDS", "PUSA", "SERV", "SPAI"]) {
    const dd = keyAccounts[t];
    assert.ok(dd?.length, `${t} has key accounts`);
    assert.ok(dd.every((a) => a.source === "dd-2026-11-23"), `${t} entries keep their source`);
    assert.ok(MATCH[t].accounts.length, `${t} accounts in the built match`);
  }
  assert.ok(keyAccounts.SPAI.some((a) => a.terms.includes("Anduril")) && keyAccounts.SPAI.some((a) => a.terms.includes("Forterra")), "owner named Anduril and Forterra for SPAI");
  assert.ok(keyAccounts.SERV.some((a) => a.kind === "partner"), "partner kind is used");
  // A rival item naming a due-diligence account now passes the gate.
  const flock = covered.counterparty.flock;
  assert.equal(flock.role, "rival");
  const r = routeCounterparty("Flock Safety loses NYPD camera contract", flock, MATCH);
  assert.equal(r.skip, null);
  assert.equal(r.ticker, "AXON");
  assert.equal(routeCounterparty("Flock Safety raises Series G", flock, MATCH).skip, "rival_no_key_account");
});

// Rival headlines that name the covered company by its everyday name (review
// of 2026-11-20): each must reach the queue under that ticker.
test("rival items naming the covered company by its everyday name are queued", () => {
  const cases = [
    ["volatus", "Volatus Aerospace signs distribution deal with Draganfly", "DPRO"],
    ["skycutter", "Skycutter beats Red Cat for Ukraine FPV order", "RCAT"],
    ["airbus_space", "Airbus and Planet sign imagery partnership", "PL"],
    ["botauto", "Bot Auto overtakes Aurora in driverless miles", "AUR"],
    ["botauto", "Bot Auto vs Kodiak: who wins Texas", "KDK"],
    ["leidos_strike", "Leidos picks Palladyne for swarm autonomy", "PDYN"],
    ["pudu", "Pudu signs MBody as US reseller", "MBAI"],
    ["garrett_security", "Garrett takes on Evolv in stadium screening", "EVLV"],
    ["one_x_tech", "1X NEO humanoid takes on Agility's Digit in warehouses", "AGLT"],
    ["capeair", "Cape Air takes over Southern Airways routes in Pennsylvania", "SRFM"],
  ];
  for (const [key, title, want] of cases) {
    const cp = covered.counterparty[key];
    assert.ok(cp, `${key} is a counterparty source`);
    const r = routeCounterparty(title, cp, MATCH);
    assert.equal(r.skip, null, `${key}: ${title}`);
    assert.equal(r.ticker, want, `${key}: ${title}`);
  }
  assert.equal(routeCounterparty("Bot Auto raises Series B", covered.counterparty.botauto, MATCH).skip, "rival_no_key_account");
});

test("a company named in the title outranks another ticker's key account", () => {
  const cp = covered.counterparty.charger_av;
  assert.deepEqual(cp.affects, ["AUR", "KDK"]);
  assert.equal(routeCounterparty("Kodiak AI and Charger Logistics launch driverless lane in Texas", cp, MATCH).ticker, "KDK");
  assert.equal(routeCounterparty("Charger Logistics adds 20 Kodiak driverless trucks", cp, MATCH).ticker, "KDK");
  assert.equal(routeCounterparty("Charger Logistics expands Laredo terminal", cp, MATCH).ticker, "AUR");
});

test("a FlightBrief Blue UAS list story that names no company routes to UMAC and its first poll is admitted seed_fresh", async () => {
  const { arrivalGate } = await import("../worker/src/lib.js");
  const cp = covered.counterparty.flightbrief_blue_uas;
  assert.deepEqual([cp.role, cp.affects[0]], ["program", "UMAC"]);
  const r = routeCounterparty("Approved drone parts list loses most of its entries overnight", cp, MATCH);
  assert.deepEqual([r.ticker, r.skip], ["UMAC", null]);
  const row = { source_key: "flightbrief_blue_uas", published: "2030-01-01T12:00:00Z", first_seen: "2030-01-02T20:00:00Z" };
  const ctx = { pipeline: "coverage", seed: true, burst: false, ownLane: false, sec: false };
  assert.equal(arrivalGate(row, ctx).admit, "seed_fresh");
  assert.equal(arrivalGate(row, { ...ctx, burst: true }).admit, "seed_fresh", "a dated fresh row is never parked with an archive burst");
  assert.equal(arrivalGate({ ...row, first_seen: "2030-01-19T00:00:00Z" }, ctx).admit, "seed_window");
});
