```yaml
ticker: BBAI
name: BigBear.ai Holdings, Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001836981
fiscal_year_end: 12-31
last_print: 2026-10-27              # Q3 2026
next_print_expected: 2027-03-early  # Q4/FY2026; not announced (FY2025 10-K filed 2026-03-02)
currency: USD
fx_as_of: n/a                       # base in USD; convert AED, EUR and GBP deals at the event-date rate
base_usd: 157500000
base_basis: "FY2026 revenue guidance midpoint ($150-165M), raised 2026-10-27"
alt_base: false
tiny_usd: 787500                    # 0.5% of base (base > $100M)
lead_usd: 15750000                  # 10% of base
unit_base: n/a
shares_outstanding: null            # not captured; take the latest 10-Q cover count before dilution math
market_cap_usd_approx: null         # compute from the share count and the event-date close
terms: ["BigBear.ai", "BigBear.ai Holdings", "Ask Sage", "Pangiam", "CargoSeer", "veriScan", "ConductorOS", "BigBear.ai Generative AI Platform", "Pangiam Threat Detection", "GFIM-OE"]
aliases: ["$BBAI", "BigBear AI", "Big Bear AI"]
match_traps:
  - {term: "BigBear|Big Bear", case: insensitive, rule: "needs .ai, AI, Ask Sage, Pangiam or a federal context; Big Bear Lake, Big Bear ski areas and other Big Bear businesses are off_entity"}
  - {term: "Orion", case: sensitive, rule: "the Orion Decision Support Platform only beside BigBear.ai"}
  - {term: "Future Flow", case: insensitive, rule: "the healthcare digital-twin product only beside BigBear.ai"}
  - {term: "McAleenan|Chaillan", case: sensitive, rule: "a person's role or trade counts only beside BigBear.ai or Ask Sage"}
removed: []
thesis_drivers: [genai_platform, fed_awards, backlog_guide, genai_mil_threat, capital_structure, screening_trade, m_and_a]
open_items:
  - {id: notes_2026, desc: "2026 convertible notes ($17.7M) due 2026-12-15: repaid, converted, refinanced or in default", expires_at: 2026-12-15}
  - {id: q4_fy26_print, desc: "Q4/FY2026 results against the $150-165M FY2026 guide and the first 2027 guide", expires_at: 2027-03-31}
group_keys: [bbai_task_orders, bbai_airports, earnings_calendar]
key_customers: [U.S. Army (GFIM-OE; Enterprise LLM Workspace), CDAO, Joint Staff J8, CBP (via SAIC and Unison subcontracts; Enhanced Passenger Processing), DHS, Department of the Air Force ($900M multiple-award IDIQ), Navy NAVAIR, FBI, U.S. Coast Guard, NASA, DOE, VA]
anchor_holders: [AE Industrial Partners (former Pangiam owner)]
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: defense_ai_platforms, kind: policy, area: "Department of War decisions on which generative AI platforms and models its users may run: GenAI.mil model lists and consolidation, service decisions to adopt or retire enterprise LLM tools, CDAO frontier-model agreements, supply-chain-risk designations of AI model vendors", actors: "Department of War, CDAO, OSD, the military services' CIOs", core: true}
#   - {id: federal_ai_buying, kind: policy, area: "US federal rules for buying and using AI: OMB AI memoranda, AI executive orders, GSA OneGov AI pricing, FedRAMP authorization policy for AI services", actors: "OMB, the White House, GSA, FedRAMP PMO", core: false}
#   - {id: screening_rules, kind: regulator, area: "Qualification lists and rules for checkpoint CT threat-detection software and for biometric entry and exit processing", actors: "TSA, ECAC, CBP, DHS", core: false}
#   - {id: defense_ai_budget, kind: budget, area: "NDAA and defense and homeland-security appropriations lines and continuing resolutions for AI, autonomy and border technology", actors: "Congress (Armed Services, Appropriations and Homeland Security), OSD Comptroller", core: false}
owner_marks: []
```

# BBAI — BigBear.ai Holdings, Inc.
_Researched 2026-12-02. NYSE: BBAI. CIK 0001836981. Based in McLean, VA. Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** Q3 2026 on 2026-10-27 ([release](https://www.sec.gov/Archives/edgar/data/0001836981/000183698126000088/earningsrelease-3q26.htm)).
- **Next print:** Q4/FY2026, about early March 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** BigBear.ai Holdings, Inc.
- **Units and products that make an item BBAI news:** Ask Sage (acquired, closed 2025-12-31, about $250M cash; rebranded the BigBear.ai Generative AI Platform for Department of War customers on 2026-07-15), Pangiam (veriScan, Enhanced Passenger Processing, Pangiam Threat Detection), CargoSeer (assets acquired 2026-01-21), ConductorOS, GFIM-OE, the Orion Decision Support Platform, Future Flow RX, ISC supply-chain security in Panama.
- **Context guards:** see `match_traps`. "Ask Sage" is a strong name; "BigBear" alone is not.

## What the stock trades on
1. **`genai_platform`: the generative AI platform.** Growth is "substantially" driven by it. New Q3 2026 customers: FBI, U.S. Coast Guard, NASA, DOE and VA. Army Enterprise LLM Workspace at IL5 ($49M-ceiling IDIQ; CDAO and Army added $10M in 2025).
2. **`fed_awards`: federal awards and recompetes.** More than $225M of awards since July 2026 (release 2026-10-13); DHS recompetes; CBP subcontracts under SAIC (five-year border systems task order) and Unison (five-year vetting contract); Army GFIM-OE ($165.15M, five-year sole-source production, 2024-10); Joint Staff J8 ($13.2M).
3. **`backlog_guide`: backlog and guidance.** Q3 2026 revenue $43.6M (+31%); gross margin 31.2%; backlog about $330M (+22% q/q, about 23% funded); FY2026 guide raised to $150-165M; goodwill impairment $76.7M; net loss $91.9M.
4. **`genai_mil_threat`: GenAI.mil.** The Pentagon's GenAI.mil (launched 2025-12-09) consolidates generative AI; the Air Force retired NIPRGPT and the Marine Corps adopted GenAI.mil, while the Army keeps the Ask Sage workspace. A service dropping or adopting the platform is direct news.
5. **`capital_structure`: capital.** Cash $77.1M plus about $322M of available-for-sale investments (Q3 2026). 2026 convertible notes $17.7M due 2026-12-15; 2029 convertible notes $124.6M due 2029-12-15, secured. AE Industrial Partners has sold repeatedly.
6. **`screening_trade`: screening and trade.** Pangiam Threat Detection received ECAC/EU APIDS Standard 1 certification on SureScan's DETECT 1000 CT (2026-11-10). Biometrics at more than 24 U.S. airports. UAE and Panama trade partnerships.
7. **`m_and_a`: acquisitions.** Management seeks "accretive, catalytic" deals and reported costs for evaluating others.

## Materiality bases
- **Revenue base B = $157.5M**, the FY2026 guidance midpoint.
  - **Tiny line:** $787.5K (0.5%). **Lead line:** $15.75M (10%).
- **Not small-base** (B ≥ $25M). Many single task orders still clear tiny.
- **Concentration:** customers above 10% of revenue were 51% of 2025 revenue (unnamed).

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger.
  - An award or obligation of $15.75M or more (`floor:lead_order`), including a CBP or Army recompete at that size.
  - A first order from a new U.S. military service, federal agency or foreign national government at or above tiny (the FBI, Coast Guard and NASA wins were Q3 2026 firsts).
  - Default or acceleration on the 2026 or 2029 notes (`floor:existence`).
- **Digest (70-89):**
  - Same-day results (floors 80); extract backlog and its funded share, gross margin, guidance and impairments.
  - Named awards of $787.5K or more by core 4.2.1.
  - A service or CDAO decision that adopts, extends, cuts or retires the Army workspace or the BigBear.ai platform (`genai_mil_threat`, core section 9 rule 3).
  - Capital raises, ATMs and convert actions by core 4.2.2; settlement of the 2026 notes resolves `notes_2026` (floor 80).
  - Acquisitions signed or closed (`deal`).
  - ECAC, TSA or national certification naming Pangiam (`permission`, `floor:regulator` 75).
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Task orders below $787.5K, or several small awards in one release: 55-68, `group:bbai_task_orders`.
  - Single-airport biometric go-lives with no contract value: 55-68, `group:bbai_airports`.
  - International MOUs (UAE, Malaysia, Panama) without volume or value: core scope rule.
- **Reject (below 40):** sponsorship and marketing deals; conference appearances; marketplace listings; stock-move pieces and retail chatter (under 20).

## Always surface (floors)
Core floors apply as written. BigBear.ai lifts:
- **Army GFIM-OE, Army LLM Workspace, CBP and DHS actions** (award, option, recompete result, protest, cancellation): at least 70 at or above tiny; a loss: `floor:key_loss` 70.
- **Short reports** naming BigBear.ai: 70-85 as an allegation (core `legal`).

## Noise patterns
- **Retail volume.** BBAI draws heavy stock chatter: under 20.
- **Roundup releases** that restate earlier awards add nothing unless they add a figure.
- **AE Industrial sales** arrive only through press or SC 13D amendments; grade by core section 5.

## Catalyst calendar
- **2026-12-15:** the $17.7M 2026 convertible notes mature (`notes_2026`).
- **Q4/FY2026 results and 2027 guidance:** about early March 2027 (`q4_fy26_print`).
- **2029-12-15:** the $124.6M 2029 convertible notes mature.
- **Context only:** GenAI.mil adoption counts and frontier-lab defense agreements that do not name BigBear.ai or Ask Sage.

## Customers, programs, agencies & counterparties
- **Army (key):** GFIM-OE; Enterprise LLM Workspace on cArmy at IL5 (built with Microsoft on Azure Government).
- **DoD (key):** CDAO, Joint Staff J8, Air Force ($900M ten-year multiple-award IDIQ), Navy NAVAIR, SeaPort NxG.
- **DHS (key):** CBP (Enhanced Passenger Processing; targeting and vetting through SAIC and Unison), TSA (qualification path for Pangiam).
- **New civilian customers (2026):** FBI, U.S. Coast Guard, NASA, DOE, VA.
- **Partners:** SureScan, Smiths Detection, Analogic; AD Ports Group / Maqta; EDGE Group (MOU); Easy Lease (IHC); Panama Transshipment Group and ISC; Carahsoft (reseller); AWS, Microsoft and Google Cloud.

## Competitors & read-through
- **Covered rivals:** Palantir (PLTR) and C3.ai (AI). An item naming BigBear.ai and either one is direct involvement for both.
- **Government tools and frontier labs:** GenAI.mil, CamoGPT; OpenAI, Google, Anthropic and xAI hold CDAO agreements. Their news counts here only when it names BigBear.ai, Ask Sage or a sheet program.
- **Integrators:** Booz Allen, SAIC, Leidos, Parsons, Scale AI, Anduril, Shield AI.
- **Screening and biometrics:** IDEMIA, Smiths Detection's own algorithms, Rapiscan, Leidos.

## Source coverage gaps
Grader-facing facts only.
- **Channels:** BigBear.ai IR releases, `edgar_bbai`, decks, the war.gov and FPDS matchers for BigBear.ai, Ask Sage and Pangiam.
- **Subcontracts** under SAIC and Unison do not appear in FPDS; they arrive only in BigBear.ai's own releases or calls.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **Potential contract value is not obligated value.** "More than $225M in total potential contract value" is ceiling-like; flag `ceiling_only`.
- **Backlog is mostly unfunded** (about 23% funded at Q3 2026); state the funded share.
- **Subcontracts.** CBP work through SAIC and Unison names BigBear.ai only in BigBear.ai's own releases; a SAIC award notice that does not name BigBear.ai is out of scope.
