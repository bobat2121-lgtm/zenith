```yaml
ticker: SOUN
name: SoundHound AI, Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001840856
fiscal_year_end: 12-31
last_print: 2026-11-05              # Q3 2026
next_print_expected: 2027-02-late   # Q4/FY2026; not announced (FY2025 was reported 2026-02-26)
currency: USD
fx_as_of: n/a                       # base in USD; convert non-USD deals at the event-date rate
base_usd: 255000000
base_basis: "FY2026 revenue guidance midpoint ($250-260M), set 2026-11-05 (first 2027 guide $350-400M)"
alt_base: false
tiny_usd: 1275000                   # 0.5% of base (base > $100M)
lead_usd: 25500000                  # 10% of base
unit_base: "restaurant locations or vehicles only when a release states the deployment size; flag pct_is_units against that stated deployment"
shares_outstanding: null            # not captured; the LivePerson close added about 41.9M shares plus about 36.9M for its secured notes; take the latest 10-Q cover count
market_cap_usd_approx: null         # compute from the share count and the event-date close
terms: ["SoundHound", "SoundHound AI", "Houndify", "SYNQ3", "LivePerson", "Interactions LLC", "SoundHound Chat AI", "OASYS Edge", "Polaris Edge"]
aliases: ["$SOUN", "Nasdaq: SOUN", "Amelia (SoundHound unit)", "Allset"]
match_traps:
  - {term: "Amelia", case: sensitive, rule: "SoundHound's enterprise AI unit only beside SoundHound or enterprise AI agents; a person named Amelia is off_entity"}
  - {term: "Interactions", case: sensitive, rule: "Interactions LLC only beside SoundHound or conversational AI; the common word never"}
  - {term: "OASYS", case: sensitive, rule: "SoundHound's agentic platform only beside SoundHound"}
  - {term: "Panda Express", case: insensitive, rule: "a SoundHound restaurant account; never the Air Force PANDA program (C3.ai)"}
removed: ["LivePerson, Inc. as a separate listed company (LPSN) after 2026-09-04"]
thesis_drivers: [guidance, liveperson_integration, auto_wins, restaurant_accounts, enterprise_agents, margins_dilution, legal_controls]
open_items:
  - {id: synergies_80m, desc: "More than $80M of the $120M annualized LivePerson cost synergies actioned before 2027-01-01: confirmed, missed or changed", expires_at: 2027-03-31}
  - {id: cfo_hire, desc: "Permanent CFO named (co-founder James Hom interim since the 2026-04-03 departure)", expires_at: 2027-06-30, note: "window set by sheet author; needs_owner"}
  - {id: ebitda_2h27, desc: "Sustained positive adjusted EBITDA in 2H 2027: reaffirmed, moved or withdrawn", expires_at: 2027-12-31}
group_keys: [soun_restaurants, earnings_calendar]
key_customers: [Hyundai Motor Group (Hyundai, Kia, Genesis), Stellantis, LG Electronics, Walmart (onn), Lucid, Tencent Intelligent Mobility, IHOP (Dine Brands), Jersey Mike's, Five Guys, Panda Express, Casey's, ManpowerGroup Experis (partner), Bogota District (Linea 195)]
anchor_holders: []
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: fcc_ai_voice, kind: regulator, area: "Rules on AI-generated voices in calls (TCPA consent and revocation, AI voice rulings) that govern outbound and customer-service voice agents", actors: "FCC", core: false}
#   - {id: ai_policy, kind: policy, area: "Rules on conversational and voice AI: EU AI Act transparency duties, US state AI and voice-biometric laws, FTC rules on AI impersonation and voice cloning", actors: "European Commission, FTC, US state legislatures", core: false}
#   - {id: china_voice_rules, kind: regulator, area: "US export controls and Chinese data rules (PIPL, Data Security Law) that reach in-car and device voice AI sold in China", actors: "BIS, Treasury, Cyberspace Administration of China", core: false}
owner_marks: []
```

# SOUN — SoundHound AI, Inc.
_Researched 2026-12-02. Nasdaq: SOUN. CIK 0001840856. Based in Santa Clara, CA. Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** Q3 2026 on 2026-11-05 ([Ex. 99.1](https://www.sec.gov/Archives/edgar/data/0001840856/000184085626000025/soun-20261105ex991earnings.htm)).
- **Next print:** Q4/FY2026, about late February 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** SoundHound AI, Inc.
- **Units that make an item SOUN news:** LivePerson (closed 2026-09-04), Interactions (2025-09-03), Amelia (2024-08-06), SYNQ3 (2024-01-03), Allset; products Houndify, SoundHound Chat AI, OASYS, OASYS Edge, Polaris, Voice Insights.
- **Context guards:** see `match_traps`. Amelia and Interactions are generic words.

## What the stock trades on
1. **`guidance`: guidance.** Q3 2026 revenue $62.4M (+48.5%); FY2026 guide $250-260M; first 2027 guide $350-400M; sustained positive adjusted EBITDA in 2H 2027. Even beats have sold off on margins (Q1 2026, -12%).
2. **`liveperson_integration`: LivePerson.** About 41.9M shares issued (fair value $283.5M); top 90 accounts above $100M ARR; management expects at least $100M of 2027 contribution and $120M of annualized synergies, more than $80M actioned before 2027-01-01.
3. **`auto_wins`: automotive and devices.** Hyundai Motor Group (seven-year deal; Kia Sorento India generative AI assistant 2026-09-30), Stellantis, a Chinese Tier 1 seven-figure minimum guarantee, LG Electronics (commerce on about 20M US smart TVs, 2026-11-03), Walmart onn, Lucid, Tencent Intelligent Mobility, two-wheelers in India.
4. **`restaurant_accounts`: restaurants.** IHOP (more than 1,800 locations), Jersey Mike's (more than 3,500), Five Guys, Panda Express, Casey's, Red Lobster, Firehouse Subs; voice AI in more than 10,000 locations.
5. **`enterprise_agents`: enterprise and government AI agents.** Seven- and eight-figure deals in healthcare, banking and utilities; Bogota District Linea 195 (about 8M residents); channel deals with ManpowerGroup Experis and Associated Carrier Group.
6. **`margins_dilution`: margins and capital.** GAAP gross margin 34.1%, non-GAAP 50.3% (Q3 2026); adjusted EBITDA -$20.7M; cash $207.6M; S-3ASR shelf and ATM use.
7. **`legal_controls`: legal and controls.** Securities class action (N.D. Cal. 3:25-cv-02915; motion to dismiss granted in part 2026-05-19); the 2025 material weakness.

## Materiality bases
- **Revenue base B = $255M**, the FY2026 guidance midpoint.
  - **Tiny line:** $1.275M (0.5%). **Lead line:** $25.5M (10%).
- **No customer above 10%** of revenue (Q3 2026 10-Q).
- **Restaurant and auto unit deals:** most releases give no dollar value; use the 4.2.1 no-value line or the grouped tier below.

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger (including a cut or withdrawal of the 2027 $350-400M guide).
  - A single deal of $25.5M or more (`floor:lead_order`).
  - A first order from a new national government at or above tiny.
- **Digest (70-89):**
  - Same-day results (floors 80); extract revenue against the guide, gross margins, adjusted EBITDA, cash, LivePerson contribution and synergies.
  - A named automotive OEM or Tier 1 design win, a named national restaurant chain win, or a named enterprise deal: by core 4.2.1, or 70-78 with no value.
  - Loss of a named restaurant chain or OEM to a rival (`money` bad news, `floor:key_loss` at a key customer).
  - Offerings and ATM programs by core 4.2.2; CEO or CFO changes; a permanent CFO resolves `cfo_hire` (floor 80).
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Single-chain location expansions with no value: 55-68, `group:soun_restaurants`.
  - Court steps in the securities case with modest change: 30-55.
- **Reject (below 40):** CES and NRA Show demos without a customer, awards, marketplace listings and figure-less agent launches (core section 7 noise line); retail stock chatter (under 20).

## Always surface (floors)
Core floors apply as written. SoundHound lifts:
- **LivePerson integration figures** (retention of the top accounts, synergy progress, churn): at least 70 (`liveperson_integration`).
- **Open items** resolve at floor 80.

## Noise patterns
- **Retail volume.** SOUN draws heavy stock chatter: under 20.
- **Event demos** (CES, the National Restaurant Association Show, EICMA): promotional unless they name a customer with a figure.
- **LivePerson legacy filings** after the close: context unless they add a SoundHound figure.

## Catalyst calendar
- **2027-01-01:** more than $80M of synergies due to be actioned (`synergies_80m`).
- **January 2027 (CES):** OASYS Edge demos; promotional unless a customer and figure are named.
- **Q4/FY2026 results:** about late February 2027.
- **2H 2027:** sustained positive adjusted EBITDA target (`ebitda_2h27`).

## Customers, programs, agencies & counterparties
- **Automotive and devices (key):** Hyundai Motor Group, Stellantis, LG Electronics, Walmart onn, Lucid, Tencent Intelligent Mobility, Iveco, Ultraviolette, Greaves Electric.
- **Restaurants (key):** IHOP, Jersey Mike's, Five Guys, Panda Express, Casey's, Red Lobster, Firehouse Subs, Habit Burger, Lazy Dog, Ruby Tuesday.
- **Enterprise and government:** Allina Health, Rakuten Securities, BNP Paribas, Randox, Bogota District.
- **Partners:** Oracle OCI (cloud host), NVIDIA, Qualcomm, Intel, Perplexity, OpenAI, Deliverect, Acrelec, ManpowerGroup Experis.

## Competitors & read-through
- **Covered rivals:** NiCE (NICE), Five9 (FIVN), Twilio (TWLO), Marchex (MCHX) and Crexendo (CXDO) in customer-service and voice AI. An item naming SoundHound and any of them is direct involvement for both.
- **Automotive voice:** Cerence, Google (Gemini on Android Automotive), Amazon (Alexa+, Alexa Custom Assistant), Apple, iFlytek, Baidu.
- **Restaurants:** Presto, ConverseNow, Hi Auto, Omilia. A rival win at a sheet key account scores 50-69 as a possible loss (core section 9 rule 4).
- **Agents:** Microsoft (Nuance), Google Cloud, Amazon Connect, Genesys, Salesforce, Sierra, Decagon, PolyAI, Parloa, Kore.ai.

## Source coverage gaps
Grader-facing facts only.
- **Channels:** SoundHound releases (GlobeNewswire blocks Workers, so the IR feed or the Nasdaq press feed), `edgar_soun`, decks.
- **Restaurant and auto wins** often appear first in the quarterly release; a later standalone release for the same win is a duplicate unless it adds a figure.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **Locations are not dollars.** "Live in more than 1,800 locations" is a deployment count; never convert it to revenue.
- **Seven- and eight-figure deals** are ranges; note the range in `why` and grade by 4.2.1 at its lower bound.
- **Share issuance for acquisitions** is dilution (core 4.2.2), separate from the deal grade.
