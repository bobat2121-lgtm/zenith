```yaml
ticker: RZLV
name: Rezolve Ai plc
as_of: 2026-12-02
asset_class: operating
filer_type: foreign_private_issuer  # 20-F / 6-K / 425, never 8-K, 10-Q or Form 4; England and Wales plc; CIK 0001920294
fiscal_year_end: 12-31
last_print: 2026-09-01              # H1 2026 (6-K)
next_print_expected: 2027-03-late   # FY2026 results and 20-F (last 20-F filed 2026-03-30); not announced
currency: USD
fx_as_of: n/a                       # reports in USD; convert GBP and EUR deals at the event-date rate
base_usd: 360000000
base_basis: "FY2026 revenue guidance of about $360M, kept 2026-09-01"
alt_base: false
tiny_usd: 1800000                   # 0.5% of base (base > $100M)
lead_usd: 36000000                  # 10% of base
unit_base: n/a
shares_outstanding: null            # not captured; take the latest 6-K or 20-F count before dilution math (ATM sales, placements and acquisition shares are frequent)
market_cap_usd_approx: null         # the stock traded under $1 in late November 2026; compute from the share count and the event-date close
terms: ["Rezolve Ai", "Rezolve AI plc", "Rezolve Ai plc", "brainpowa", "Brain Commerce", "Brain Checkout", "RezolvePay", "Crownpeak", "ViSenze", "Subsquid", "TraceWare"]
aliases: ["$RZLV", "Nasdaq: RZLV", "Rezolve Reward", "Reward Loyalty UK"]
match_traps:
  - {term: "Rezolve", case: insensitive, rule: "needs Rezolve Ai or RZLV; the word 'resolve' and other Rezolve companies are off_entity"}
  - {term: "Reward", case: sensitive, rule: "Rezolve's Reward unit (Reward Loyalty UK) only beside Rezolve or bank-linked cashback; the common word never"}
  - {term: "Smartpay", case: insensitive, rule: "Rezolve's stablecoin-payments unit only beside Rezolve; Smartpay Holdings (ASX) is off_entity"}
  - {term: "Bluedot|GroupBy", case: insensitive, rule: "Rezolve units only beside Rezolve; other Bluedot and GroupBy companies are off_entity"}
  - {term: "SQD", case: sensitive, rule: "the Subsquid token only when Rezolve's holding or impairment is named"}
  - {term: "Wagner", case: sensitive, rule: "Dan Wagner's trades and roles count only beside Rezolve"}
removed: []
thesis_drivers: [going_concern, guidance_arr, channel_proof, commerce_bid, listing_capital, short_legal, agentic_commerce]
open_items:
  - {id: monroe_loan, desc: "Monroe Capital term loan (about $103.7M, $10M minimum-liquidity covenant) due 2026-12-31: extended, refinanced, repaid or in default", expires_at: 2026-12-31}
  - {id: nasdaq_bid_price, desc: "Nasdaq minimum bid-price deficiency notice, reverse split or compliance step (stock under $1 since late November 2026; no notice seen when written)", expires_at: 2027-06-30, note: "window set by sheet author; needs_owner"}
  - {id: crownpeak_notes_20m, desc: "Crownpeak seller notes: $20M due 2027-04-01 ($30M more due 2027-12-31)", expires_at: 2027-04-01}
  - {id: arr_exit_2026, desc: "Exit-2026 ARR of at least $500M: reported, missed or withdrawn", expires_at: 2027-03-31}
  - {id: ebitda_june_2027, desc: "Positive adjusted EBITDA for the month ending 2027-06-30: reaffirmed, met or missed", expires_at: 2027-08-31}
group_keys: [rzlv_case_studies, earnings_calendar]
key_customers: [Mastercard (worldwide reseller), Tata Consultancy Services (reseller), Tech Mahindra (alliance), Microsoft (Foundry and Azure Marketplace), Google Cloud (reseller; database customer), NatWest (Reward client), Visa (Reward distribution), Zilch, Reliance Retail (AJIO)]
anchor_holders: []
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: agentic_payments, kind: regulator, area: "Rules for agent-initiated and card-linked payments, loyalty and stablecoin settlement (payment-services rules, stablecoin legislation and licensing)", actors: "UK FCA, US Treasury and banking regulators, European Commission", core: false}
#   - {id: ai_policy, kind: policy, area: "Rules on AI in commerce and consumer interactions: EU AI Act obligations, UK GDPR and ePrivacy, US state AI acts (Colorado, Utah)", actors: "European Commission, UK ICO, US state legislatures", core: false}
owner_marks: []
```

# RZLV — Rezolve Ai plc
_Researched 2026-12-02. Nasdaq: RZLV. CIK 0001920294. England and Wales plc; foreign private issuer (20-F, 6-K, 425). Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** H1 2026 on 2026-09-01 (6-K).
- **Next print:** FY2026 results and 20-F, about late March 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** Rezolve Ai plc (CEO Dan Wagner).
- **Units and products that make an item RZLV news:** Brain Suite (Brain Commerce, Brain Checkout), brainpowa commerce LLMs, TraceWare, RezolvePay, Reward (Reward Loyalty UK, acquired 2026-02-10/11 for $239.6M at close), Crownpeak (acquired 2025-12-01), GroupBy, ViSenze, Bluedot, Smartpay, Subsquid, Techouts.
- **Context guards:** see `match_traps`. Reward, Smartpay, Bluedot and GroupBy are shared names.
- **Filer map:** releases and results arrive as 6-Ks; bids as 425s. No Form 4.

## What the stock trades on
1. **`going_concern`: liquidity.** Interim statements carry going-concern doubt per a secondary source (verify against the H1 6-K exhibit). Unrestricted cash $33.2M and restricted cash $67.4M at H1 2026; working-capital deficit $205.2M. Monroe term loan about $103.7M due 2026-12-31; management said a non-dilutive structure was "in place but not yet announced" (Investor Day, 2026-10-06/07).
2. **`guidance_arr`: guidance and ARR.** H1 2026 revenue $130.8M; gross margin 48.9%; FY2026 guide about $360M; exit-2026 ARR target at least $500M; about $60M of annualized cost savings and a target of positive adjusted EBITDA for the month ending 2027-06-30 (2026-11-19).
3. **`channel_proof`: channel proof points.** Mastercard (worldwide non-exclusive reseller since 2026-10-05; no minimums), TCS (reseller since May 2026), Tech Mahindra (alliance, Aug 2026), Microsoft (brainpowa in Foundry), Google Cloud (reseller; selected Rezolve's distributed database for Web3 datasets, 2026-08-25). Named joint customers or revenue would be the first proof.
4. **`commerce_bid`: Commerce.com.** Two hostile exchange proposals for Commerce.com (CMRC, ex-BigCommerce) were rejected in 2026; Rezolve says it is not making a new proposal.
5. **`listing_capital`: listing and capital.** The stock trades under $1; ATM sales, placements ($250M at $4.00 in January 2026), a $300M buyback mandate with no plan to use it.
6. **`short_legal`: short reports and litigation.** Fuzzy Panda Research short report (2025-09-29); Rosen Law Firm investigation (2025-10-17); the Yorkville and JBAAM suit in New York.
7. **`agentic_commerce`: agentic commerce.** Agent-payment and shopping launches by OpenAI, Google, Mastercard, Visa, Shopify and Meta can open or close distribution for RezolvePay.

## Materiality bases
- **Revenue base B = $360M**, the FY2026 guide.
  - **Tiny line:** $1.8M (0.5%). **Lead line:** $36M (10%).
- **Debt test (core 4.2.2):** the Monroe loan (about $103.7M) is about 29% of B: a refinancing or extension of that size scores on the "principal ≥25% of B" debt row (75-85).
- **Revenue is mostly acquired.** Organic figures are rarely given; state when a figure includes acquisitions.

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Default, acceleration or a going-concern statement in a primary filing (`floor:existence`), or a Nasdaq delisting determination.
  - A Monroe refinancing or extension that settles the 2026-12-31 maturity (resolves `monroe_loan`, floor 80; Lead when it removes or confirms going-concern doubt).
  - Results with a core Lead trigger (including withdrawal of the $360M guide or the $500M ARR target).
  - A signed acquisition or sale at or above 25% of market cap; a revived Commerce.com agreement.
- **Digest (70-89):**
  - Results (floors 80; 6-K exhibits): extract revenue, gross margin, adjusted EBITDA, cash split into restricted and unrestricted, ARR and debt.
  - Named channel deals that pass the core section 7 substance test, and named joint customers through Mastercard, TCS, Tech Mahindra, Microsoft or Google (`channel_proof`).
  - Equity raises and ATM programs by core 4.2.2 (dilution, never cash).
  - Nasdaq bid-price notices (3.01-type deficiency 70-78, +10 with a going-concern note).
  - A follow-up short report naming Rezolve (70-85 as an allegation).
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Customer case-study releases (Intersport Elverys, Flowtech, Dubarry type) with a performance figure but no contract value: 55-65, `group:rzlv_case_studies`.
  - 425 filings that restate the Commerce.com case without new terms: under 40.
- **Reject (below 40):** marketplace listings, analyst placements, conference appearances and figure-less agentic launches (core section 7 noise line); stock moves without company news and retail chatter (under 20).

## Always surface (floors)
Core floors apply as written. Rezolve lifts:
- **Any Monroe loan amendment, waiver, covenant test or default:** at least 80 while `monroe_loan` is open.
- **Crownpeak seller-note payments or extensions:** at least 70 (`crownpeak_notes_20m`).

## Noise patterns
- **Intraday move pieces** ("soaring without news"): under 20.
- **Investor-presentation 6-Ks** with image-only slides: no figures can be read; cap 55 by core section 5 unless a release carries the figures.
- **Law-firm solicitations:** under 15.

## Catalyst calendar
- **2026-12-31:** Monroe term loan matures (`monroe_loan`).
- **2027-04-01:** $20M of Crownpeak seller notes due (`crownpeak_notes_20m`).
- **2027-12-31:** the remaining $30M of Crownpeak seller notes due.
- **FY2026 results and the 20-F:** about late March 2027, with the exit ARR figure (`arr_exit_2026`).
- **Month ending 2027-06-30:** positive adjusted EBITDA target (`ebitda_june_2027`).

## Customers, programs, agencies & counterparties
- **Channel (key):** Mastercard, TCS, Tech Mahindra, Microsoft, Google Cloud, Visa (Reward distribution; Mashreq), ACI Worldwide and Grupo Carso (pre-revenue).
- **Reward clients (key):** NatWest (10+ years), American Express, Zilch, Mashreq.
- **Retail and brand logos:** Reliance Retail (AJIO), H&M, ASOS, Adidas, Sephora, PUMA, Tommy Hilfiger, Urban Outfitters.
- **Lenders and investors:** Monroe Capital, Crownpeak Technology Holdings (seller notes), Experian and TransUnion (Reward backers).

## Competitors & read-through
- **Commerce platforms:** Shopify, Commerce.com, Salesforce Commerce Cloud, Adobe.
- **Search and discovery:** Algolia, Bloomreach, Constructor.io, Coveo, Zoovu.
- **Card-linked offers:** Cardlytics.
- **Model providers named as possible competitors in the 20-F:** OpenAI, Anthropic, Microsoft, Google, Cohere. Their news counts here only when it names Rezolve or a sheet counterparty acting on Rezolve's products (core section 9).

## Source coverage gaps
Grader-facing facts only.
- **Channels:** Rezolve releases (GlobeNewswire blocks Workers, so the IR feed or the Nasdaq press feed), `edgar_rzlv` (6-K, 20-F, 425).
- **Investor-presentation 6-Ks** may be image-only; the figures must come from a release or later filing.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **ARR, revenue and run rate are different figures.** Rezolve's ARR includes acquired businesses; never treat ARR as revenue.
- **Restricted cash** includes loyalty-partner advances; state unrestricted cash separately.
- **Reseller agreements without minimums** are distribution, not orders; grade them by the core section 7 substance test, never as revenue.
