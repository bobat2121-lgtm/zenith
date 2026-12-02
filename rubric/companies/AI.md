```yaml
ticker: AI
name: C3.ai, Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001577526
fiscal_year_end: 04-30
last_print: 2026-09-02              # Q1 FY2027 (quarter ended 2026-07-31)
next_print_expected: 2026-12-early  # Q2 FY2027 (quarter ended 2026-10-31); not confirmed (last year's Q2 came out 2025-12-03)
currency: USD
fx_as_of: n/a                       # base in USD; convert non-USD deals at the event-date rate
base_usd: 225000000
base_basis: "FY2027 revenue guidance midpoint ($210-240M), reiterated 2026-09-02"
alt_base: false
tiny_usd: 1125000                   # 0.5% of base (base > $100M)
lead_usd: 22500000                  # 10% of base
unit_base: n/a
shares_outstanding: null            # not captured; take the latest 10-Q cover count (Class A and Class B) before dilution math
market_cap_usd_approx: null         # compute from the share count and the event-date close; check against the $2B small-cap line for Form 4 purchases
terms: ["C3.ai", "C3 AI", "C3 Agentic AI", "C3 Generative AI", "C3 AI Studio", "C3 Code", "C3 AI Reliability", "C3 AI Readiness", "C3 AI Platform", "PANDA predictive maintenance"]
aliases: ["$AI", "NYSE: AI", "C3 IoT (former name)", "C3 Energy (former name)", "C3.ai Inc."]
match_traps:
  - {term: "AI", case: sensitive, rule: "the ticker only as $AI, NYSE: AI or beside C3.ai; the word AI never matches"}
  - {term: "C3", case: sensitive, rule: "needs C3.ai or C3 AI; military C3, the Citroën C3 and other C3 names are off_entity"}
  - {term: "PANDA", case: sensitive, rule: "the Air Force Rapid Sustainment Office predictive-maintenance program only; Panda Express is a SoundHound account"}
  - {term: "Shell", case: sensitive, rule: "Shell plc as a C3.ai customer only when C3 is named; 'shell company' never"}
  - {term: "Siebel", case: sensitive, rule: "Thomas Siebel's trades and roles count only beside C3.ai; Siebel Systems history is context"}
  - {term: "accelerator", case: insensitive, rule: "a C3 AI accelerator event only when C3 is named; startup accelerators and particle accelerators are off_entity"}
removed: []
thesis_drivers: [fy_guide, federal_awards, enterprise_ai_adoption, partner_channel, control_leadership, cash_burn, model_access]
open_items:
  - {id: q2_fy27_print, desc: "Q2 FY2027 results against the $51.0-55.0M revenue guide (non-GAAP operating loss $34.5-42.5M); the FY2027 $210-240M guide held, raised or cut", expires_at: 2026-12-31, note: "date not confirmed when written"}
  - {id: sale_review, desc: "Reported strategic review or sale exploration (Reuters, 2025-11-10): an agreement, a bid, an SC 13D or an end to the review", expires_at: 2027-06-30, note: "window set by sheet author; needs_owner"}
  - {id: bkr_jv_2028, desc: "Baker Hughes joint venture (renewed through June 2028): renewal, scope change or termination", expires_at: 2028-06-30}
  - {id: panda_ceiling, desc: "Air Force RSO PANDA ($450M ceiling through October 2029): a task order, airframe expansion, protest or cut", expires_at: 2029-10-31}
group_keys: [ai_awards, ai_accelerators, earnings_calendar]
key_customers: [U.S. Air Force Rapid Sustainment Office (PANDA), U.S. Department of War, USDA, Defense Logistics Agency, U.S. Marine Corps, U.S. Department of Energy, NATO NCIA, Royal Navy / UK MoD, Shell, Baker Hughes (joint venture), ExxonMobil, Holcim, Heidelberg Materials, Ford, Johnson & Johnson, GSK, Seaspan, Thales]
anchor_holders: []
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: federal_ai_buying, kind: policy, area: "US federal rules for buying and using AI: OMB AI memoranda, AI executive orders, GSA OneGov AI pricing and MAS AI listings, FedRAMP authorization policy for AI services", actors: "OMB, the White House, GSA, FedRAMP PMO", core: true}
#   - {id: defense_ai_platforms, kind: policy, area: "Department of War decisions on which AI platforms and models its users may run: GenAI.mil model lists, CDAO enterprise AI agreements, supply-chain-risk designations of AI model vendors", actors: "Department of War, CDAO, OSD", core: false}
#   - {id: defense_ai_budget, kind: budget, area: "NDAA and defense appropriations lines and continuing resolutions for AI readiness, predictive maintenance and enterprise AI software", actors: "Congress (Armed Services and Appropriations), OSD Comptroller", core: false}
owner_marks: []
```

# AI — C3.ai, Inc.
_Researched 2026-12-02. NYSE: AI. CIK 0001577526. Based in Redwood City, CA. Fiscal year ends April 30. AI Applications segment._
- **Last print:** Q1 FY2027 on 2026-09-02 (quarter ended 2026-07-31).
- **Next print:** Q2 FY2027 (quarter ended 2026-10-31), date not confirmed when written. Last year's Q2 came out 2025-12-03; a third-party tracker shows about 2026-12-09.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric. This sheet keeps C3's base, its entity terms and the lifts tied to its thesis drivers.

## Identity & matching
- **Legal entity:** C3.ai, Inc. (formerly C3 IoT and C3 Energy). Ticker AI on the NYSE.
- **Products that make an item AI news:** the C3 Agentic AI Platform, C3 AI Studio, C3 Code (announced 2026-04-06), C3 Generative AI, C3 AI Reliability, C3 AI Readiness, C3 AI Supply Chain apps, the C3 AI Strategic Integrator (OEM) Program, PANDA for the Air Force.
- **The ticker trap.** "AI" is the most common word in this coverage. Only `$AI`, "NYSE: AI" or C3.ai in the same item make it this company.
- **Context guards:** see `match_traps`.

## What the stock trades on
1. **`fy_guide`: the turnaround guide.** FY2026 revenue $250.3M (subscription $227.1M), net loss $470.4M. FY2027 guide $210-240M, reiterated 2026-09-02. Q1 FY2027 revenue $52.4M (subscription $49.2M), free cash flow +$2.1M, cash $651.1M. Q2 guide $51.0-55.0M.
2. **`federal_awards`: federal and defense.** Federal, defense and aerospace were 55% of fiscal Q3 2026 bookings; federal bookings rose 138% y/y in Q1 FY2027. PANDA ($450M ceiling through October 2029); USDA enterprise AI platform; DLA, USMC, Department of War and DOE agreements. FedRAMP authorization 2025-12-11.
3. **`enterprise_ai_adoption`: enterprise AI adoption.** C3 AI accelerator events and any statistics C3 gives for them; pilot and Initial Production Deployment (IPD) counts and conversions to production; new major enterprise customers (fiscal Q1 2027 named Heidelberg Materials, Ford, Johnson & Johnson, Holcim and Seaspan). IPD and conversion counts were reported on recent calls; verify any baseline against the transcript before using it.
4. **`partner_channel`: partners.** 89% of bookings closed with or through partners. Microsoft (alliance, Azure Marketplace), AWS, Google Cloud, Baker Hughes (joint venture through June 2028, more than $500M cumulative revenue), Booz Allen, McKinsey QuantumBlack, Fractal, Cathexis, PwC, Capgemini, Cognizant, RTX, Vonage.
5. **`control_leadership`: control and leadership.** Founder Thomas Siebel resumed as CEO on 2026-06-03/04 (Stephen Ehikian stayed as President) and reportedly bought about 6.17M shares at $11.16. Reuters reported a sale exploration on 2025-11-10. Siebel's role, health and purchases, any bid or SC 13D, and CFO changes move the stock.
6. **`cash_burn`: restructuring and cash.** Headcount fell from 1,075 to about 700; the company targets up to $135M of annual savings.
7. **`model_access`: models and lab competition.** C3's apps are model-agnostic and sold into federal and air-gapped settings. Anthropic and OpenAI compete with the C3 Agentic AI Platform, most directly on customer-owned, private, on-premises or sovereign data; xAI's Grok is a comparable.

## Materiality bases
- **Revenue base B = $225M**, the FY2027 guidance midpoint.
  - **Tiny line:** $1.125M (0.5%). **Lead line:** $22.5M (10%).
- **RPO:** $203.1M at FY2026 year end, $129.3M due within 12 months (10-K, 2026-06-24).
- **Concentration:** one customer-entity was 14% of FY2026 revenue (unnamed in the 10-K).
- **Not small-base** (B ≥ $25M).

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger, including a withdrawal of the FY2027 guide.
  - An award or obligation of $22.5M or more (`floor:lead_order`), such as a PANDA task order at that size.
  - A first order from a new U.S. military service, federal agency or foreign national government at or above tiny.
  - A buyout agreement, rival bid or tender for C3.ai (`control`, `floor:buyout`).
  - Going-concern language or non-reliance (none so far).
- **Digest (70-89):**
  - Same-day results (floors 80). Extract revenue against the guide, subscription revenue, RPO, bookings growth, federal share, cash, free cash flow, and IPD and conversion counts.
  - Named awards and agreements of $1.125M or more by core 4.2.1; with no value, a binding named agreement defaults to 70-78.
  - Accelerator or IPD statistics, or a named major enterprise adopting (core section 7 enterprise-AI signals): 60-75 plus the `enterprise_ai_adoption` lift.
  - Siebel open-market purchases at a small-base level or cluster buying (core section 5), CEO, CFO or President changes (75-88), and an SC 13D from a strategic or activist holder (70-85).
  - A partner deal that passes the core section 7 substance test (a commitment, co-sell obligation, revenue share or value).
  - Earnings-date notice: fixed at 75, `group:earnings_calendar`.
- **Borderline (40-69):**
  - Single government task orders below $1.125M: 55-68, `group:ai_awards`.
  - An accelerator notice or recap with no figure and no named enterprise: 40-55, `group:ai_accelerators`.
- **Reject (below 40):** marketplace listings, analyst placements (Forrester, Gartner), webinars and figure-less product or "agent" releases (core section 7 noise line); stock-move pieces and retail chatter (under 20).

## Always surface (floors)
Core floors apply as written. C3 lifts:
- **PANDA, USDA, DLA, USMC, DoW and DOE actions** (award, option, protest, cancellation) at or above tiny: at least 70; a loss at a key customer: `floor:key_loss` 70.
- **Baker Hughes joint-venture changes:** at least 70 (`bkr_jv_2028`).
- **Open items** resolve at floor 80.

## Noise patterns
- **The word "AI".** Most items that match only "AI" are not this company: 0-5 `off_entity` when they reach the queue.
- **Retail and valuation pieces** ("C3.ai vs Palantir", price targets): under 20.
- **Award and ranking releases** (Forrester Wave, "named a Leader"): under 30.
- **Syndicated copies** of Business Wire releases are duplicates unless they add a fact.

## Catalyst calendar
- **Q2 FY2027 results** (`q2_fy27_print`): early to mid December 2026, date not confirmed.
- **C3 AI accelerator events** (one-day events, per C3's events listing; verify the dates). A notice is 40-55; statistics or named enterprises lift it.
  - **2026-12-09:** C3 AI accelerator, Detroit.
  - **2026-12-15:** C3 AI accelerator, Redwood City.
  - **2026-12-17:** C3 AI accelerator, Atlanta.
- **Q3 FY2027 results:** about late February 2027.
- **Baker Hughes joint venture:** runs through June 2028.
- **PANDA ceiling:** $450M through October 2029.

## Customers, programs, agencies & counterparties
- **Federal and defense (key):** Air Force Rapid Sustainment Office (PANDA), Department of War, USDA, DLA, USMC, DOE, NATO NCIA, Royal Navy / UK MoD.
- **Commercial (key):** Shell (C3 AI Reliability expanded worldwide on Azure, 2026-06-04), ExxonMobil, Holcim, Heidelberg Materials, Ford, Johnson & Johnson, GSK, Seaspan, Thales, U.S. Steel, McLaren Automotive.
- **Channel:** Baker Hughes joint venture (no longer exclusive in oil and gas; not a related party since 2023-06-30), Microsoft, AWS, Google Cloud, Booz Allen, McKinsey QuantumBlack, integrators (Fractal, Cathexis for the Intelligence Community, PwC, Capgemini, Cognizant).

## Competitors & read-through
- **Covered rivals:** Palantir (PLTR) and BigBear.ai (BBAI). An item naming C3 and either one is direct involvement for both.
- **Frontier labs:** Anthropic and OpenAI compete for enterprise AI; xAI (Grok) is a comparable. Their news counts here only when it names C3.ai or a sheet customer acting in C3's category (core section 9). Securing-data offerings from the labs are graded on the Auxiliary page.
- **Platforms and integrators:** Microsoft, AWS, Google Cloud, Salesforce (Agentforce), ServiceNow, Databricks, Snowflake, Accenture, Capgemini, Lockheed Martin, Booz Allen (the last four named as in-house-build competitors in the 10-K).
- **Industrial AI:** Cognite, AspenTech, Avathon, Uptake.
- **Everything else is `out_of_scope`.**

## Source coverage gaps
Grader-facing facts only.
- **Channels:** C3.ai IR releases (Business Wire blocks Workers, so the IR feed or the Nasdaq press feed), `edgar_ai`, decks, the war.gov and FPDS matchers for C3.ai.
- **Accelerator events** may arrive only through C3's events pages or trade press; the event date is the event's own date.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **Bookings, RPO and revenue are different figures.** Bookings growth percentages are not revenue.
- **Ceilings.** PANDA's $450M is a ceiling; test the task order.
- **Agreements without values.** C3 lists named agreements in results releases. In the results item they are results context; a separate release about one named agreement is graded on its own.
- **Published text:** never write "AI" alone as the company's name in a headline; write "C3.ai".
