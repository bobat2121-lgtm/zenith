```yaml
ticker: NICE
name: NiCE Ltd.
as_of: 2026-12-02
asset_class: operating
filer_type: foreign_private_issuer  # 20-F / 6-K, never 8-K or 10-Q; Israel; CIK 0001003935
fiscal_year_end: 12-31
last_print: 2026-11-04              # Q3 2026 (6-K)
next_print_expected: 2027-02-mid    # Q4/FY2026; not announced (FY2025 was reported 2026-02-19)
currency: USD
fx_as_of: n/a                       # reports in USD; convert GBP, AUD and EUR awards at the event-date rate
base_usd: 3180000000
base_basis: "FY2026 revenue guidance midpoint ($3.17-3.19B), reiterated 2026-11-04"
alt_base: false
tiny_usd: 15900000                  # 0.5% of base (base > $100M)
lead_usd: 318000000                 # 10% of base
unit_base: "agents or seats: no company-wide seat count is disclosed; size seat deals in dollars or flag pct_is_units only against a stated deployment"
shares_outstanding: null            # not captured; take the latest 20-F or 6-K count (ordinary shares and ADS) before buyback or dilution math
market_cap_usd_approx: null         # below $6B in late 2026 per press; compute from the share count and the event-date close
terms: ["NiCE Ltd", "NICE Ltd", "NICE Systems", "NICE inContact", "CXone", "CXone Mpower", "Cognigy", "NiCE Cognigy", "Actimize", "NICE Actimize", "NiCE Actimize"]
aliases: ["$NICE", "Nasdaq: NICE", "TASE: NICE", "inContact (former unit name)"]
match_traps:
  - {term: "NICE|NiCE|Nice", case: sensitive, rule: "the company only beside CXone, Cognigy, Actimize, contact center, CX or Ltd; the UK National Institute for Health and Care Excellence, Nice the city and the adjective are off_entity"}
  - {term: "Mpower", case: sensitive, rule: "CXone Mpower only; other Mpower companies are off_entity"}
  - {term: "Enlighten", case: sensitive, rule: "NiCE Enlighten AI only beside NiCE or CXone"}
  - {term: "Brookfield", case: insensitive, rule: "an AI item only when the Actimize sale is named"}
removed: []
thesis_drivers: [cloud_growth, ai_arr, actimize_sale, gov_megadeals, ai_native_pressure, partner_channel, capital_return]
open_items:
  - {id: actimize_sale, desc: "Actimize sale: a signed agreement, a price change or collapse of the reported Brookfield exclusivity (about $2B, Sky News 2026-09-23), and the stated use of proceeds", expires_at: 2027-03-31, note: "window set by sheet author; needs_owner"}
  - {id: cognigy_fedramp, desc: "FedRAMP authorization for Cognigy AI Agents (targeted H1 2027)", expires_at: 2027-06-30}
  - {id: fy26_print_2027_guide, desc: "Q4/FY2026 results and the first 2027 guide: cloud growth against the ~12% FY2026 guide and AI ARR growth", expires_at: 2027-03-15}
group_keys: [nice_seats, earnings_calendar]
key_customers: [HM Revenue & Customs (via Capgemini), UK Department for Work and Pensions, Services Australia, Openreach (BT Group), AOK PLUS, AOK Bayern, State of Tennessee DHS, RingCentral (resale partner)]
anchor_holders: []
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: ai_policy, kind: policy, area: "Rules on AI in customer service and contact centers: EU AI Act implementing acts and transparency duties for conversational AI, EU and UK sovereign-cloud and data-residency mandates for public-sector contact centers, US state AI laws on automated customer decisions", actors: "European Commission, UK government, US state legislatures and attorneys general", core: false}
#   - {id: fcc_ai_voice, kind: regulator, area: "Rules on AI-generated and automated voice calls and robocalls (TCPA consent and revocation, AI voice rulings, STIR/SHAKEN) that govern outbound AI agents", actors: "FCC", core: false}
#   - {id: aml_rules, kind: regulator, area: "Anti-money-laundering and financial-crime rules that drive Actimize demand while NiCE owns it", actors: "FinCEN, OCC, EU AMLA", core: false}
owner_marks: []
```

# NICE — NiCE Ltd.
_Researched 2026-12-02. Nasdaq and TASE: NICE. CIK 0001003935. Israeli foreign private issuer (20-F and 6-K). Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** Q3 2026 on 2026-11-04 (6-K).
- **Next print:** Q4/FY2026, about mid-February 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** NiCE Ltd. (styled NICE Ltd. and NICE Systems in older filings).
- **Franchises:** CXone Mpower (cloud CCaaS and workforce engagement); NiCE Cognigy (conversational and agentic AI, acquired September 2025 for $955M); Actimize (financial crime and compliance, being sold).
- **The name trap.** "NICE" in capitals is also the UK health body, and "Nice" is a city and a word. Require CXone, Cognigy, Actimize, contact-center or CX context, or "NiCE Ltd".
- **Filer map:** results and material events arrive as 6-Ks (core section 5; a 6-K follows the item its exhibit matches). No 8-K, 10-Q or Form 4.

## What the stock trades on
1. **`cloud_growth`: cloud growth against the guide.** Q3 2026 revenue $790.7M (+8.0%); cloud revenue $622.7M (+10.6%, +12.2% excluding a one-time $10M credit). FY2026 cloud growth guided to about 12%, the second cut this year; revenue guide $3.17-3.19B reiterated; non-GAAP EPS raised to $11.12-11.32. Shares fell about 9.7% after the print.
2. **`ai_arr`: AI ARR.** $392M in Q3 2026 (+46%), 16% of cloud revenue; target 30% of cloud revenue by 2028. Cognigy exit-ARR target $85M by December 2026.
3. **`actimize_sale`: the Actimize sale.** Brookfield reportedly has exclusivity at about $2B (Sky News, 2026-09-23); nothing signed. Actimize had 2024 revenue of $453.5M (16.6% of the total).
4. **`gov_megadeals`: sovereign-cloud government contact centers.** HMRC (about $670M over eight years, Capgemini prime; NiCE's largest deal), DWP (about 40,000 agents, more than $100M, displaced Genesys), Services Australia (reported $578M).
5. **`ai_native_pressure`: AI-native and platform competition.** Sierra, Decagon, Genesys, Salesforce Agentforce Contact Center, Amazon Connect, Microsoft Dynamics 365 Contact Center; the shift from seat licenses to outcome-based pricing.
6. **`partner_channel`: channel.** RingCentral (bi-directional resale, 2026-07-23), AWS, Microsoft, Salesforce, ServiceNow, Snowflake; integrators Capgemini, Route 101, Accenture, Deloitte, TTEC.
7. **`capital_return`: buybacks and restructuring.** $383M of buybacks YTD 2026; cash $351M, no debt; a 5% workforce cut with $15-20M of charges, mostly in Q4 2026. 2028 target: $3.5B revenue.

## Materiality bases
- **Revenue base B = $3,180M**, the FY2026 guidance midpoint.
  - **Tiny line:** $15.9M (0.5%). **Lead line:** $318M (10%).
- **Large-cap grouping applies (B > $1B).** Named seat or agent wins below $15.9M go to `group:nice_seats` at 55-68 (core section 7 grouped tiers).
- **Actimize sale magnitude:** a sale at about $2B is about 63% of B. The core `deal` row (seller) gives 90-95 when consideration is at least B or 25% of market cap; check the market cap on the event date (below $6B in late 2026 per press).

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger (a cloud-growth guide cut with a miss, a withdrawal, a 10% move in the revenue guide midpoint).
  - A signed Actimize sale (`deal` as seller, when consideration is at least 25% of market cap) or its collapse after signing.
  - A buyout agreement or bid for NiCE (`control`).
  - A single award of $318M or more (`floor:lead_order`).
- **Digest (70-89):**
  - Same-day results (floors 80). A change to the cloud-growth or AI ARR guide is a guidance change (core section 3, software results).
  - Named government or enterprise awards of $15.9M or more by core 4.2.1; with no value, a binding named deal defaults to 70-78.
  - FedRAMP authorization for Cognigy AI Agents (`permission`; resolves `cognigy_fedramp`, floor 80).
  - RingCentral renewal or non-renewal, and partner deals that pass the core section 7 substance test.
  - Buyback authorizations of 5% of market cap or more (core 4.2.2), CEO or CFO changes (CEO Scott Russell).
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Named seat or agent wins below $15.9M: 55-68, `group:nice_seats`.
  - Actimize customer wins (DNB, KeyBank type) while the sale is pending: 50-65.
  - Cognigy model integrations (OpenAI, Anthropic, Deepgram, ElevenLabs) with no customer or figure: noise line, unless they change pricing terms.
- **Reject (below 40):** Gartner Magic Quadrant placements, NiCE World keynotes, webinars, "AI Specialization" partner badges, marketplace listings (core section 7 noise line); stock-move pieces (under 20).

## Always surface (floors)
Core floors apply as written. NiCE lifts:
- **HMRC, DWP and Services Australia milestones, scope changes or problems:** at least 70.
- **Actimize sale steps** (signing, regulatory approval, close, termination): at least 75 (`floor:deal_signed` on signing or close).
- **Open items** resolve at floor 80.

## Noise patterns
- **The UK health body.** "NICE guidance", "NICE approves" and drug-appraisal stories are off-entity 0-5.
- **TASE duplicates.** TASE (MAYA) filings duplicate the 6-K.
- **Trade-press restatements** of the HMRC or DWP deals add nothing unless they add a figure or a milestone.

## Catalyst calendar
- **Actimize sale** (`actimize_sale`): no date set; nothing signed.
- **Q4/FY2026 results and 2027 guide** (`fy26_print_2027_guide`): about mid-February 2027.
- **Restructuring charges:** $15-20M, mostly in Q4 2026.
- **Cognigy FedRAMP** (`cognigy_fedramp`): targeted H1 2027.
- **HMRC contract:** May 2026 to May 2034, plus a two-year option.
- **NiCE World:** June (product event, promotional unless it carries figures).

## Customers, programs, agencies & counterparties
- **Government (key):** HMRC (CXone plus Cognigy on UK sovereign cloud; Capgemini prime, Route 101 services, Gamma telephony), DWP, Services Australia, State of Tennessee DHS.
- **Enterprise:** Openreach (BT Group), AOK PLUS and AOK Bayern (EU sovereign cloud), Mercedes-Benz, Lufthansa Group, Nestlé and Toyota (Cognigy customers).
- **US federal:** FedRAMP Moderate for CXone; no large federal award (the IRS contact center went to TTEC, the VA to Salesforce).
- **Actimize:** DNB, KeyBank.

## Competitors & read-through
- **Covered rivals:** Five9 (FIVN), the closest public CCaaS comparable; SoundHound (SOUN), Twilio (TWLO), Crexendo (CXDO) and Marchex (MCHX) overlap in CX and voice AI. An item naming NiCE and any of them is direct involvement for both.
- **CCaaS and CX AI:** Genesys, Amazon Connect, Talkdesk, Cisco Webex Contact Center, Content Guru, Microsoft, Zoom, Salesforce Agentforce Contact Center, Google Cloud.
- **AI-native agents:** Sierra, Decagon. Their wins count here only at a sheet key account (core section 9 rule 4).
- **WEM:** Verint and Calabrio under Thoma Bravo.
- **Everything else is `out_of_scope`.**

## Source coverage gaps
Grader-facing facts only.
- **Channels:** NiCE press releases, `edgar_nice` (6-K and 20-F), decks. UK and Australian government awards arrive through trade press or tender notices.
- **6-K exhibits** carry the release; open the exhibit before scoring above 39 (core section 5).
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **AI ARR, cloud revenue and total revenue are different figures.** AI ARR is annualized; never add it to revenue.
- **Government deal values** often include VAT, services and options; state what the figure covers and test NiCE's share only when the source gives it.
- **6-K exhibits** carry the release; open the exhibit before scoring above 39 (core section 5).
