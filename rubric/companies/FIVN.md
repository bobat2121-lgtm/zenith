```yaml
ticker: FIVN
name: Five9, Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001288847
fiscal_year_end: 12-31
last_print: 2026-11-early           # Q3 2026; exact release date not captured in this sheet
next_print_expected: 2027-02-late   # Q4/FY2026 with the first guide that includes Level AI; not announced
currency: USD
fx_as_of: n/a
base_usd: 1293200000
base_basis: "Q3 2026 revenue $323.3M x 4 (the FY2026 guidance midpoint was not captured when written; re-base on it once read from the Q3 release)"
alt_base: false
tiny_usd: 6466000                   # 0.5% of base (base > $100M)
lead_usd: 129320000                 # 10% of base
unit_base: "agents or seats: no company-wide seat count is disclosed; size seat deals in dollars or flag pct_is_units only against a stated deployment"
shares_outstanding: null            # not captured; take the latest 10-Q cover count before dilution math
market_cap_usd_approx: null         # compute from the share count and the event-date close; check against the $2B small-cap line for Form 4 purchases
terms: ["Five9", "Five9 Inc", "Five9 Genius", "Five9 Fusion"]
aliases: ["$FIVN", "Nasdaq: FIVN", "Five9, Inc."]
match_traps:
  - {term: "Level AI", case: sensitive, rule: "Five9's unit (closed late November 2026) only beside Five9 or as the company Level AI; 'next-level AI' is never a match"}
  - {term: "Genius", case: sensitive, rule: "the Five9 Genius platform only beside Five9"}
  - {term: "five nine|five 9", case: insensitive, rule: "reliability jargon (99.999%) is never Five9"}
removed: []
thesis_drivers: [subscription_growth, ai_revenue, level_ai, enterprise_deals, google_channel, leadership_control]
open_items:
  - {id: level_ai_guide, desc: "First guide that includes Level AI (closed late November 2026 per 8-K): its revenue contribution and the AI revenue growth guide", expires_at: 2027-03-31}
  - {id: f100_ramp, desc: "Fortune 100 financial-services deal (about $100M over five years through Google Cloud Marketplace, ramping to about $25M subscription ARR): ramp progress or the customer's name", expires_at: 2027-12-31, note: "window set by sheet author; needs_owner"}
group_keys: [fivn_seats, earnings_calendar]
key_customers: [Unnamed Fortune 100 financial-services customer (Google Cloud Marketplace), Google Cloud (partner and marketplace), Salesforce (partner), ServiceNow (Five9 Fusion partner)]
anchor_holders: []
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: fcc_ai_voice, kind: regulator, area: "Rules on AI-generated and automated voice calls and robocalls (TCPA consent and revocation, AI voice rulings, STIR/SHAKEN) that govern outbound dialing and AI agents", actors: "FCC", core: false}
#   - {id: ai_policy, kind: policy, area: "Rules on AI in customer service: EU AI Act transparency duties for conversational AI, US state AI laws on automated customer decisions", actors: "European Commission, US state legislatures and attorneys general", core: false}
owner_marks: []
```

# FIVN — Five9, Inc.
_Researched 2026-12-02. Nasdaq: FIVN. CIK 0001288847. Based in San Ramon, CA. Fiscal year ends Dec 31. AI Applications segment. Facts here come from Five9's Q3 2026 release, its Level AI 8-K and trade press; a full sheet review against the 10-K is still due (flag `sheet_stale` if an item contradicts a line here)._
- **Last print:** Q3 2026, early November 2026. The stock fell about 19.8% after the print.
- **Next print:** Q4/FY2026, about late February 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** Five9, Inc. Cloud contact center (CCaaS) plus AI agents; a Gartner CCaaS Leader serving more than 4,000 enterprises.
- **Units and products that make an item FIVN news:** Level AI (acquired; an alias after the close), Five9 Genius, Five9 Fusion (for ServiceNow and others), the Enterprise CX AI offering with Google Cloud.
- **Context guards:** see `match_traps`.

## What the stock trades on
1. **`subscription_growth`: subscription growth and retention.** Q3 2026 revenue $323.3M (+13%); subscription revenue +16%; dollar-based retention 109% (LTM, Q3 2026).
2. **`ai_revenue`: AI revenue.** About $45M in Q3 2026 (+91%); the full-year AI growth guide was raised to at least 75%. AI revenue's share of subscription revenue.
3. **`level_ai`: the Level AI acquisition.** $325M cash, announced 2026-11-05, closed late November 2026 (8-K); about $20M of standalone ARR growing about 50%. Integration, retention and its share of the AI guide.
4. **`enterprise_deals`: large enterprise deals.** The Fortune 100 financial-services deal (about $100M over five years via Google Cloud Marketplace; little 2026 contribution); $1M ARR customer adds.
5. **`google_channel`: Google Cloud.** The joint Enterprise CX AI offering (2026-01) with Gemini Enterprise and Vertex AI; Marketplace deals.
6. **`leadership_control`: leadership and control.** CEO Amit Mathradas since 2026-02-02; takeover interest is a recurring theme for the CCaaS group.

## Materiality bases
- **Revenue base B = $1,293.2M** (Q3 2026 × 4). Re-base on the FY2026 guidance midpoint once it is read from the Q3 release; until then note the basis in `why`.
  - **Tiny line:** $6.466M (0.5%). **Lead line:** $129.3M (10%).
- **Large-cap grouping applies (B > $1B).** Named seat or agent wins below $6.466M go to `group:fivn_seats` at 55-68.
- **Level AI magnitude:** $325M is about 25% of B: a signed or closed `deal` at 75-88 (`floor:deal_signed`).

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger.
  - A buyout agreement or bid for Five9 (`control`).
  - A single award of $129.3M or more (`floor:lead_order`).
- **Digest (70-89):**
  - Same-day results (floors 80); extract subscription growth, AI revenue and its growth, retention, $1M ARR customer counts, the Level AI contribution and guidance.
  - Named enterprise deals of $6.466M or more by core 4.2.1; with no value, a binding named deal defaults to 70-78.
  - Google Cloud or other platform deals that pass the core section 7 substance test.
  - CEO or CFO changes; an SC 13D from an activist or strategic holder.
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Named seat or agent wins below tiny: 55-68, `group:fivn_seats`.
  - Product releases with a named customer but no figure.
- **Reject (below 40):** Gartner placements, CX Summit keynotes, webinars, marketplace listings and figure-less AI releases (core section 7 noise line); stock-move pieces (under 20).

## Always surface (floors)
Core floors apply as written. Five9 lifts:
- **Level AI integration steps that change the guide or retention:** at least 70 (`level_ai_guide`, floor 80 when resolved).
- **Ramp news or the name of the Fortune 100 customer:** at least 70 (`f100_ramp`).

## Noise patterns
- **Reliability jargon.** "Five nines" is never Five9.
- **CCaaS roundups** that list Five9 among vendors are context, not news.
- **Syndicated copies** of Business Wire releases are duplicates unless they add a fact.

## Catalyst calendar
- **Q4/FY2026 results and the first guide with Level AI** (`level_ai_guide`): about late February 2027.
- **Fortune 100 ramp** (`f100_ramp`): toward about $25M subscription ARR.
- **CX Summit:** product event; promotional unless it carries figures.

## Customers, programs, agencies & counterparties
- **Enterprise:** the unnamed Fortune 100 financial-services customer; more than 4,000 enterprise customers.
- **Partners:** Google Cloud (Enterprise CX AI, Marketplace), Salesforce, ServiceNow (Five9 Fusion).

## Competitors & read-through
- **Covered rivals:** NiCE (NICE), Twilio (TWLO), SoundHound (SOUN), Crexendo (CXDO) and Marchex (MCHX). An item naming Five9 and any of them is direct involvement for both.
- **CCaaS:** Genesys, Amazon Connect, Talkdesk, Cisco Webex Contact Center, Avaya, Content Guru, Microsoft, Zoom, RingCentral.
- **AI-native agents:** Sierra, Decagon, PolyAI.
- **Everything else is `out_of_scope`.**

## Source coverage gaps
Grader-facing facts only.
- **Channels:** Five9 IR releases (Business Wire blocks Workers, so the IR feed or the Nasdaq press feed), `edgar_fivn`, decks.
- **This sheet was written from the Q3 2026 release, the Level AI 8-K and trade press;** re-base B on the FY2026 guidance midpoint when it is read.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **AI revenue, subscription revenue and ARR are different figures.** Level AI's ARR is standalone and annualized.
- **Marketplace deals.** A deal transacted through Google Cloud Marketplace is a Five9 contract; the marketplace listing itself is noise.
- **Published text:** facts only; never name Five9 for an item that does not.
