```yaml
ticker: PLTR
name: Palantir Technologies Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001321655
fiscal_year_end: 12-31
last_print: 2026-11-02              # Q3 2026
next_print_expected: 2027-02-early  # Q4/FY2026 with FY2027 guidance; not announced
currency: USD
fx_as_of: n/a                       # base in USD; convert GBP and EUR awards at the event-date rate
base_usd: 8532000000
base_basis: "FY2026 revenue guidance midpoint ($8.530-8.534B), raised 2026-11-02"
alt_base: false
tiny_usd: 42660000                  # 0.5% of base (base > $100M)
lead_usd: 853200000                 # 10% of base
unit_base: n/a
shares_outstanding: null            # not captured; take the latest 10-Q cover count before any dilution math (core 4.2.4)
market_cap_usd_approx: null         # compute from the share count and the event-date close; never assume a price
terms: ["Palantir", "Palantir Technologies", "Palantir USG", "Maven Smart System", "ShipOS", "ImmigrationOS", "AIPCon", "Palantir AIP", "Palantir Foundry", "Palantir Gotham", "Palantir Apollo"]
aliases: ["$PLTR", "Palantir USG Inc.", "MSS NATO", "Sovereign AI Operating System (SAIOS)"]
match_traps:
  - {term: "Foundry|Gotham|Apollo|AIP", case: sensitive, rule: "Palantir products only beside Palantir; chip foundries, New York, Apollo Global or NASA and other AIPs are off_entity"}
  - {term: "Maven", case: sensitive, rule: "the Maven Smart System program only beside Palantir, the Army, NGA, CDAO or NATO; Maven Clinic and Apache Maven are off_entity"}
  - {term: "TITAN", case: sensitive, rule: "the Army TITAN ground station only; other TITAN products are off_entity"}
  - {term: "Vantage", case: sensitive, rule: "Army Vantage only beside the Army or Palantir; Vantage Data Centers is off_entity"}
  - {term: "Palantir.net|Palantir Net", case: insensitive, rule: "an unrelated web agency: off_entity 0-5"}
  - {term: "Karp|Thiel|Cohen", case: sensitive, rule: "a person's trade or role counts only when Palantir or PLTR is named in the same item"}
removed: []
thesis_drivers: [us_commercial, fy_guide, gov_awards, enterprise_ai_adoption, model_stack, intl_gov, controversy]
open_items:
  - {id: titan_fy27_tranche, desc: "Army TITAN FY2027 production tranche: award, size or slip (production phase began 2026-09-01: Palantir prime at $127M, 8 systems over 18 months)", expires_at: 2027-09-30, note: "window set by sheet author; needs_owner"}
  - {id: sole_source_244m, desc: "Reported Pentagon sole-source funding of up to ~$244M through March 2027 (2026-08-11): a contract action, J&A or notice naming Palantir", expires_at: 2027-03-31}
  - {id: nhs_fdp_decision, desc: "NHS England Federated Data Platform: extension or re-tender decision (contract runs to 2029; re-tender reported for late 2027)", expires_at: 2027-12-31}
  - {id: golden_dome_c2, desc: "Golden Dome command-and-control software award naming Palantir (reported 2026-03-25, anonymous-sourced)", expires_at: 2027-06-30, note: "window set by sheet author; needs_owner"}
group_keys: [pltr_awards, earnings_calendar]
key_customers: [U.S. Army (enterprise agreement up to $10B; Maven Smart System; TITAN), DoW / CDAO, NATO NCIA (MSS NATO), UK Ministry of Defence, NHS England (FDP), U.S. Navy NAVSEA (ShipOS), DHS / ICE, L3Harris, Lumen Technologies, Optum Serve (UnitedHealth), Stellantis, Airbus (Skywise)]
anchor_holders: []
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: defense_ai_platforms, kind: policy, area: "Department of War decisions on which AI platforms and models its users may run: GenAI.mil model lists, CDAO enterprise AI agreements, supply-chain-risk designations of AI model vendors, and programs of record for AI targeting and data platforms", actors: "Department of War, CDAO, OSD", core: true}
#   - {id: federal_ai_buying, kind: policy, area: "US federal rules for buying and using AI: OMB AI memoranda, AI executive orders, GSA OneGov AI pricing and MAS AI listings, FedRAMP authorization policy for AI services", actors: "OMB, the White House, GSA, FedRAMP PMO", core: false}
#   - {id: defense_ai_budget, kind: budget, area: "NDAA and defense appropriations lines and continuing resolutions for AI, data platforms, Golden Dome command and control and Army command-and-control software", actors: "Congress (Armed Services and Appropriations), OSD Comptroller", core: false}
#   - {id: ai_export_controls, kind: regulator, area: "US export controls on AI models, AI chips and advanced computing that govern sovereign AI deployments abroad", actors: "BIS", core: false}
owner_marks: []
```

# PLTR — Palantir Technologies Inc.
_Researched 2026-12-02. Nasdaq: PLTR. CIK 0001321655. Based in Denver, CO. Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** Q3 2026 on 2026-11-02 ([Ex. 99.1](https://www.sec.gov/Archives/edgar/data/0001321655/000132165526000045/a2026q3ex991pressrelease.htm)).
- **Next print:** Q4/FY2026 with FY2027 guidance, expected early February 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric. This sheet keeps Palantir's base, its entity terms, and the lifts tied to its thesis drivers.

## Identity & matching
- **Legal entities:** Palantir Technologies Inc.; Palantir USG, Inc. (the federal contracting entity).
- **Products and programs that make an item PLTR news:** AIP (AI Platform), Foundry, Gotham, Apollo; Maven Smart System (MSS, MSS NATO); Army TITAN ground station software; Army Vantage; ShipOS; ImmigrationOS and ICE Investigative Case Management; the Sovereign AI Operating System (SAIOS) reference architecture with NVIDIA.
- **Context guards:** see `match_traps`. Product names alone never prove Palantir; they need Palantir or the program office in the same item.
- **Not PLTR news:** stories about Palantir's founders' politics or share sales that do not come from a filing; Palantir.net.

## What the stock trades on
1. **`us_commercial`: US commercial growth.** Q3 2026 US commercial revenue $984M (+148% y/y), above US government ($953M, +96%) for the first time. US commercial remaining deal value $6.517B (+79%). FY2026 US commercial guide above $3.559B.
2. **`fy_guide`: guidance and the pace of raises.** FY2026 revenue guide raised to $8.530-8.534B (from $8.150-8.158B in August); adjusted operating income $5.245-5.249B; adjusted free cash flow $4.8-5.0B. Shares slipped about 3% after hours despite the beat.
3. **`gov_awards`: US government awards and ceilings.** Army enterprise agreement (up to $10B over 10 years, consolidating 75 contracts; a ceiling, not a commitment). Maven Smart System became a program of record by the 2026-03-09 Deputy Secretary memo; its IDIQ ceiling is about $1.3B through 2029; future contracting runs through the Army. TITAN production (2026-09-01). ShipOS (up to $448M over two years). ICE ICM and ImmigrationOS.
4. **`enterprise_ai_adoption`: enterprise AI adoption.** AIP bootcamps and their statistics; AIPCon customer showcases; US commercial customer count (686 in Q3 2026, +29%); deal counts (Q3 2026: 212 deals of $1M or more, 107 of $5M or more, 64 of $10M or more); US commercial TCV ($1.463B in Q3 2026); new major enterprise customers.
5. **`model_stack`: the models Palantir runs and who competes on secure data.** Claude ran inside classified AIP and Maven workflows until the Department of War designated Anthropic a supply-chain risk (about 2026-03-03/05); Palantir reportedly has to swap models in parts of Maven. NVIDIA Nemotron models for classified and air-gapped agencies (2026-06-29). Anthropic and OpenAI also compete with AIP for enterprise and government AI, most directly on customer-owned, private, on-premises or sovereign data; xAI's Grok (Grok for Government) is a product and valuation comparable.
6. **`intl_gov`: international government.** NATO MSS NATO (operational on NATO classified networks in 2026); UK MoD enterprise agreement (GBP 240.6M, 2026-04-01 to 2029-03-31, within a partnership worth up to GBP 750M); NHS England FDP (up to GBP 330M).
7. **`controversy`: political and legal risk.** ICE work and civil-liberties litigation, congressional letters, European pushback on government data platforms.

## Materiality bases
- **Revenue base B = $8,532M**, the FY2026 guidance midpoint set 2026-11-02.
  - **Tiny line:** $42.66M (0.5%). **Lead line:** $853.2M (10%).
  - Test total contract value, or obligated value when stated. An enterprise-agreement or IDIQ ceiling alone is `ceiling_only` (core 4.2.1).
- **Q3 2026:** revenue $2.313B (+96% y/y); TCV $2.918B.
- **Large-cap grouping applies (B > $1B).** Named public-agency awards and task orders below $42.66M go to `group:pltr_awards` at 60-68; the merged card surfaces at 70+.
- **Share count:** not captured in this sheet. Read the latest 10-Q cover before dilution math.

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines. Palantir examples and thesis lifts:
- **Lead (90-100):**
  - Results with a core Lead trigger (a guidance move of 10% or more at the midpoint, a withdrawal, or a miss of 20% or more).
  - A single award or obligation of $853.2M or more (`floor:lead_order`).
  - A first order from a new U.S. military service, federal agency or foreign national government at or above tiny (core lead override). Palantir already sells to most U.S. services; confirm the buyer is new.
  - A Golden Dome command-and-control software award naming Palantir at or above lead (`golden_dome_c2`).
- **Digest (70-89):**
  - Same-day results without a Lead trigger (floors `results` and `guidance` 80). Extract US commercial revenue and growth, remaining deal value, customer count, deal counts and TCV (core section 3, software results).
  - Named awards and task orders of $42.66M or more, by core 4.2.1. TITAN tranches, Maven ceiling raises or orders, Army enterprise-agreement task orders, ShipOS extensions.
  - A Department of War decision that changes which models Maven or AIP may run, naming Palantir or Maven (`model_stack`; core section 9 rule 3).
  - A new major enterprise customer or a named expansion with a value at or above tiny; without a value, the 4.2.1 named-counterparty default of 70-78 (`enterprise_ai_adoption`).
  - AIP bootcamp, AIPCon or customer-count statistics that move `enterprise_ai_adoption`: 60-75 (core section 7), lifted by the thesis driver.
  - Earnings-date notice: fixed at 75, `group:earnings_calendar`.
  - CEO, CFO, President or CTO change (CEO Alex Karp; President Stephen Cohen).
- **Borderline (40-69):**
  - Named public-agency awards below $42.66M: 60-68, `group:pltr_awards`.
  - Partnerships with a covered small company: grade the PLTR side on the ladder unless the deal is at least $42.66M (core section 6 `covered_pair` limit). The small company keeps its own floor.
  - A bootcamp or AIPCon notice with no figure and no named enterprise: 40-55.
- **Reject (below 40):** marketplace listings, partner badges, analyst placements, webinars and figure-less "AI partnership" or feature releases (core section 7 noise line); retail stock chatter, price targets and options flow (under 20); Form 4 10b5-1 sales and Form 144 (core section 5).

## Always surface (floors)
Core floors apply as written. Palantir lifts:
- **Any award, cancellation, protest or ceiling change on a sheet program** (Army enterprise agreement, Maven Smart System, TITAN, ShipOS, ICE ICM, NATO MSS, UK MoD, NHS FDP): at least 70 when at or above tiny, else the `pltr_awards` line. A loss at a key customer takes `floor:key_loss` 70.
- **Open items** resolve at floor 80 (`titan_fy27_tranche`, `sole_source_244m`, `nhs_fdp_decision`, `golden_dome_c2`).

## Noise patterns
- **Retail volume.** PLTR draws heavy stock-chatter coverage (price targets, "should you buy", valuation pieces, options flow, politicians' trades): under 20, `reason:out_of_scope`.
- **Insider sales.** Karp, Thiel and Cohen sales are recurring; 10b5-1 sales score 15-35 (core section 5) and rarely arrive (Forms 4 and 144 are not collected).
- **Syndicated copies** of Palantir releases are duplicates unless they add a fact.
- **Co-mentions on other covered names' sources** (ONDS, SATL, SRFM) are covered-to-covered only when the item reports a transaction between the two companies.

## Catalyst calendar
- **Q4/FY2026 results and FY2027 guidance:** about early February 2027 (not announced).
- **2027-03-31:** the reported sole-source funding window ends (`sole_source_244m`).
- **TITAN FY2027 production tranches** (`titan_fy27_tranche`): timing unknown.
- **NHS FDP decision** (`nhs_fdp_decision`): re-tender reported for late 2027; contract to 2029.
- **UK MoD enterprise agreement:** runs 2026-04-01 to 2029-03-31.
- **Maven IDIQ ceiling:** about $1.3B through 2029.
- **Context only, never scored as PLTR items:** lab and hyperscaler launches that do not name Palantir (on-premises Claude via AWS, OpenAI for Government, Grok for Government); they belong on the Auxiliary page.

## Customers, programs, agencies & counterparties
- **U.S. Army (key):** enterprise agreement (2025-07-31, up to $10B); Maven Smart System; TITAN (L3Harris subcontract $53M; Anduril $65M alongside Palantir's $127M); Personnel Data Environment.
- **Department of War / CDAO (key):** Maven program of record; model designations.
- **U.S. Navy (key):** ShipOS (2025-12-09, up to $448M; BlueForge Alliance).
- **DHS / ICE (key):** ICM (exclusive award 2026-01); ImmigrationOS (about $30M, extended to about $60M).
- **International (key):** NATO NCIA (MSS NATO), UK MoD (GBP 240.6M), NHS England FDP (up to GBP 330M).
- **Commercial (key):** Lumen (more than $200M multi-year, resells Palantir), Optum Serve (UnitedHealth), L3Harris, Stellantis, Airbus (Skywise, extended 2026-02-11), Tampa General, NVIDIA.
- **Partners:** NVIDIA (Nemotron, SAIOS), Oracle OCI, AWS, Microsoft, Google Cloud, Databricks, Snowflake, Fujitsu, Armada, Knox Systems, Dell, Cisco, Rackspace, Nebius.

## Competitors & read-through
- **Covered rivals:** C3.ai (AI) and BigBear.ai (BBAI). An item naming Palantir and either one is direct involvement for both.
- **Frontier labs:** Anthropic and OpenAI compete for enterprise and government AI; xAI (Grok) is a comparable. Their news counts here only when it names Palantir, a Palantir product or a sheet program (core section 9). Their securing-data offerings (customer-owned, private, on-premises or sovereign data) are graded on the Auxiliary page.
- **Hyperscalers and platforms:** Microsoft, AWS, Google Cloud, Databricks, Snowflake, ServiceNow, Salesforce, SAP.
- **Defense software:** Anduril (Lattice), Scale AI, Booz Allen, SAIC, Leidos, Shield AI, Vannevar Labs.
- **Everything else is `out_of_scope`:** peer wins and financings, lab launches, sector budgets that name no Palantir program.

## Source coverage gaps
Grader-facing facts only.
- **Channels:** Palantir's own newsroom and IR releases, `edgar_pltr` (full material-filings policy), decks, the war.gov daily contracts and FPDS matchers. The Nasdaq press feed for PLTR is analyst spam and is not a release channel.
- **Government records** (war.gov, FPDS, UK Find a Tender) are official records: grade the obligated value they state, with the event date from the record.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **Ceilings are not revenue.** The Army agreement ($10B), the Maven ceiling (about $1.3B) and ShipOS ($448M) are ceilings. Test the obligated value or task order; flag `ceiling_only` otherwise.
- **US commercial TCV, remaining deal value and revenue are different figures.** Never add them.
- **Deal counts are quarterly.** "212 deals of $1M or more" is a Q3 2026 count, not a backlog.
- **Model designations.** Two designations of Anthropic were litigated in 2026 with different results; state which one an item concerns and never infer Palantir's model use from a ruling.
- **Published text:** facts only. Never name Palantir in a headline for an item that does not name it.
