```yaml
ticker: CXDO
name: Crexendo, Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001075736
fiscal_year_end: 12-31
last_print: 2026-11-03              # Q3 2026
next_print_expected: 2027-03-early  # Q4/FY2026; not announced
currency: USD
fx_as_of: n/a                       # base in USD; convert GBP, EUR and AUD licensee deals at the event-date rate
base_usd: 100800000
base_basis: "Q3 2026 revenue $25.2M x 4 (no revenue guidance; management cites a $100M annualized run rate)"
alt_base: false
tiny_usd: 504000                    # 0.5% of base (base > $100M)
lead_usd: 10080000                  # 10% of base
unit_base: "service-provider licensees: 250+ on the NetSapiens platform; 8M+ end users"
shares_outstanding: null            # not captured; take the latest 10-Q cover count before dilution math
market_cap_usd_approx: null         # compute from the share count and the event-date close; small-cap Form 4 purchase rule applies (core 5)
terms: ["Crexendo", "NetSapiens", "Estech Systems", "Crexendo VIP", "NetSapiens Flow", "Crexendo Marketplace"]
aliases: ["$CXDO", "Nasdaq: CXDO", "ESI (Estech Systems)"]
match_traps:
  - {term: "CAIRO", case: sensitive, rule: "Crexendo's AI receptionist only beside Crexendo; Cairo the city is off_entity"}
  - {term: "ESI", case: sensitive, rule: "Estech Systems only beside Crexendo or Estech; other ESIs are off_entity"}
  - {term: "Mihaylo", case: sensitive, rule: "the founder's trades and roles count only beside Crexendo"}
removed: []
thesis_drivers: [organic_growth, licensee_wins, upgrades_rpo, ai_attach, m_and_a, oci_platform, regulation]
open_items:
  - {id: outlook_2027, desc: "A 2027 organic growth outlook or framing (management declined to give one on 2026-11-03), or Q4/FY2026 results", expires_at: 2027-03-31}
  - {id: flow_ga, desc: "NetSapiens Flow general availability (targeted mid-2027)", expires_at: 2027-09-30, note: "grace set by sheet author; needs_owner"}
group_keys: [cxdo_licensees, earnings_calendar]
key_customers: [NetSapiens licensees (250+ service providers), NUSO (preferred carrier and licensee), Altigen Technologies, Gamma Communications (cooperation), Oracle OCI (host), VOIPLY, Popp Communications]
anchor_holders: []                  # founder Steven G. Mihaylo holds about 29%: an insider, not an anchor holder (core 5)
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: fcc_ai_voice, kind: regulator, area: "FCC rules for VoIP and cloud voice providers and their licensees: robocall mitigation and STIR/SHAKEN, TCPA rules on AI-generated voices, E911 (Kari's Law, RAY BAUM'S Act), Universal Service Fund contributions", actors: "FCC, USAC", core: true}
owner_marks: []
```

# CXDO — Crexendo, Inc.
_Researched 2026-12-02. Nasdaq: CXDO. CIK 0001075736. Based in Tempe, AZ. Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** Q3 2026 on 2026-11-03.
- **Next print:** Q4/FY2026, about early March 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** Crexendo, Inc.
- **Businesses that make an item CXDO news:** NetSapiens (UCaaS/CCaaS softswitch licensed to more than 250 service providers; acquired 2021), Crexendo VIP (direct UCaaS), Estech Systems (ESI; acquired 2026-03-02 for $35M), CAIRO (AI receptionist and orchestrator, launched 2026-01-14), the Ecosystem Vendor Partner program, the Crexendo Marketplace.
- **Context guards:** see `match_traps`. CAIRO and ESI need Crexendo in the same item.

## What the stock trades on
1. **`organic_growth`: organic growth.** Q3 2026 revenue $25.2M (+44%, ESI-driven); organic growth 5% (Q2 7%, Q1 15.9%; YTD 9.1%); no 2027 framing; some hires and expenses deferred.
2. **`licensee_wins`: NetSapiens licensee wins.** 16 new licensees YTD 2026 (14 in all of 2025), 5 in Q3; average initial contract value above $400K in Q3. Metaswitch migrations were 4 of 11 first-half wins.
3. **`upgrades_rpo`: upgrades and RPO.** Upgrade orders fell to 6 in Q3 (from 7, 9 and 14); RPO $139.6M, flat.
4. **`ai_attach`: AI attach.** CAIRO revenue +20% q/q; "meaningful" CAIRO revenue expected mid-to-late 2027; usage-priced conversation intelligence; 22 AI-focused partners among 66 vendors; native IETF vCon support.
5. **`m_and_a`: acquisitions.** ESI drives reported growth; management is evaluating further M&A. Cash $22.8M and notes payable about $4.7M at 2026-09-30.
6. **`oci_platform`: Oracle Cloud Infrastructure.** The whole hosted platform and its licensees run on OCI.
7. **`regulation`: VoIP regulation.** Robocall mitigation, STIR/SHAKEN, TCPA AI-voice rules, E911 and USF contributions apply to Crexendo and its licensees.

## Materiality bases
- **Revenue base B = $100.8M** (Q3 2026 × 4; no guidance).
  - **Tiny line:** $504K (0.5%). **Lead line:** $10.08M (10%).
- **Not small-base** (B ≥ $25M), but most licensee contracts are near or above tiny: an initial contract above $400K is about 0.4% of B.
- **Units:** a licensee win with no value is a named counterparty: 70-78 by the 4.2.1 no-value line when binding.

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger.
  - A single licensee or carrier deal of $10.08M or more (`floor:lead_order`).
  - A buyout agreement or bid for Crexendo (`control`).
  - An acquisition with consideration of at least B or 25% of market cap (`floor:deal_transformational`).
- **Digest (70-89):**
  - Same-day results (floors 80); extract organic growth, licensee counts and contract values, upgrade orders, RPO, CAIRO revenue, adjusted EBITDA and cash.
  - Named licensee wins and Metaswitch or BroadSoft replacements at or above tiny, or binding with no value: 70-78.
  - Acquisitions signed or closed (`deal`); a first 2027 outlook resolves `outlook_2027` (floor 80).
  - Founder or insider open-market purchases (core section 5 small-cap rule).
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Several small licensee or partner additions in one release: 55-68, `group:cxdo_licensees`.
  - Ecosystem partner additions (AI vendors) without a figure.
- **Reject (below 40):** awards ("Product of the Year"), user-group sponsorships, podcasts, marketplace listings and figure-less AI releases (core section 7 noise line); stock-move pieces (under 20).

## Always surface (floors)
Core floors apply as written. Crexendo lifts:
- **Oracle OCI changes that Crexendo discloses** (pricing, outage affecting its platform, co-sell): at least 70 (`oci_platform`).
- **Open items** resolve at floor 80.

## Noise patterns
- **Release reposts.** CloudCommunications.com and TMCnet repost every release: duplicates.
- **Partner co-releases** about the NetSapiens user group (sponsors, showcases) are promotional unless they carry a licensee figure.
- **Founder-trust sales** (Form 4) do not arrive (core section 5); press about them is under 30.

## Catalyst calendar
- **Q4/FY2026 results and any 2027 framing** (`outlook_2027`): about early March 2027.
- **NetSapiens Flow GA** (`flow_ga`): targeted mid-2027.
- **CAIRO revenue:** "meaningful" from mid-to-late 2027.
- **NetSapiens user group meeting:** autumn; promotional unless it carries figures.

## Customers, programs, agencies & counterparties
- **Licensees (key):** more than 250 service providers; named: NUSO (preferred carrier in 40+ countries), Altigen Technologies (2026-01-29 licensing deal), VOIPLY, Popp Communications (a Metaswitch replacement), Estech Systems before its acquisition.
- **Partners:** Gamma Communications (cooperation on OCI, 2025-10-29), Oracle OCI, Ozonetel, OneReach.ai, Tresic, Meetric, Snom, Telarus.

## Competitors & read-through
- **Covered rivals:** Twilio (TWLO), NiCE (NICE), Five9 (FIVN), SoundHound (SOUN) and Marchex (MCHX). An item naming Crexendo and any of them is direct involvement for both.
- **Platforms:** Alianza (owner of Metaswitch since 2025-03-04), Cisco BroadSoft and Webex, Ribbon, Ooma and 2600Hz. Alianza or Cisco news counts here only when it names Crexendo or NetSapiens.
- **UCaaS:** RingCentral, 8x8, Zoom, Microsoft Teams Phone, Nextiva, Dialpad, Vonage, Mitel, Intermedia.

## Source coverage gaps
Grader-facing facts only.
- **Channels:** Crexendo releases (ACCESS Newswire and Newswire.com), `edgar_cxdo`, decks.
- **Licensee wins** are often announced by the licensee or in trade press first; either copy names Crexendo or NetSapiens and counts.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **Reported vs organic.** ESI drives reported growth; always state organic growth.
- **RPO and licensee contract values are multi-year;** never treat them as annual revenue.
- **Microcap context:** a $400K licensee contract is material here; do not down-rank it as "small".
