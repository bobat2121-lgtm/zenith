```yaml
ticker: MCHX
name: Marchex, Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001224133
fiscal_year_end: 12-31
last_print: 2026-11-10              # Q3 2026
next_print_expected: 2027-03-early  # Q4/FY2026 with the first 2027 outlook (deferred to this report)
currency: USD
fx_as_of: n/a
base_usd: 64000000
base_basis: "Q3 2026 revenue $16.0M x 4, Archenia included (Q4 2026 guide 'at least $15.0M' is a quarter guide; no full-year guide)"
alt_base: false
tiny_usd: 640000                    # 1% of base (base <= $100M)
lead_usd: 6400000                   # 10% of base
unit_base: "dealer rooftops or franchise locations only when a release states the program size (about 3,000 dealers in the 2025 OEM program)"
shares_outstanding: null            # not captured; Class A (25 votes) and Class B; take the latest 10-Q cover counts before dilution math
market_cap_usd_approx: null         # compute from the share count and the event-date close; small-cap Form 4 purchase rule applies (core 5)
terms: ["Marchex", "Archenia", "Marchex Engage", "Engage for Service", "Marchex Marketing Edge", "Archenia Qualified Lead"]
aliases: ["$MCHX", "Nasdaq: MCHX", "MarchX (transcription error)", "Arcania (transcription error for Archenia)"]
match_traps:
  - {term: "Engage", case: sensitive, rule: "Marchex Engage only beside Marchex; the common word never"}
  - {term: "Horowitz", case: sensitive, rule: "Russell Horowitz's trades and roles count only beside Marchex"}
  - {term: "Telmetrics", case: insensitive, rule: "the earn-out litigation and settlement only beside Marchex"}
removed: []
thesis_drivers: [outlook_2027, oem_dealer_programs, ai_voice_agent, archenia, concentration, legal_regulatory, control]
open_items:
  - {id: outlook_2027, desc: "First 2027 outlook, deferred to the Q4 2026 report (early March 2027)", expires_at: 2027-03-31}
  - {id: controls_remediation, desc: "Remediation of the disclosure-controls weakness from the Archenia earn-out calculation error (Q3 2026)", expires_at: 2027-03-31}
  - {id: telmetrics_installment, desc: "Telmetrics settlement installment of $500K due 2027-05-17 (about $2.1M settlement, 2026-04-14)", expires_at: 2027-05-17}
  - {id: notes_tranche1, desc: "First tranche (about $3.3M) of the $10M 6% Archenia convertible notes, convertible at $1.80, due July 2027: converted, paid or extended", expires_at: 2027-07-31}
group_keys: [mchx_dealers, earnings_calendar]
key_customers: [Unnamed Customer A (11-12% of 1H 2026 revenue), unnamed automotive OEM dealer programs (portal approval 2026-10-27; about 3,000 dealers 2025), unnamed national auto repair chain (several hundred locations), unnamed advertising and media AI Voice Agent customer (about $400K annualized), Solera (integration partner)]
anchor_holders: []                  # founder Russell C. Horowitz holds about 75% of the vote: an insider, not an anchor holder (core 5)
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: fcc_ai_voice, kind: regulator, area: "FCC rules on AI-generated voices, call consent and revocation (TCPA), robocall mitigation, STIR/SHAKEN and call labeling that govern AI voice agents, call tracking and pay-per-call lead flows", actors: "FCC", core: true}
#   - {id: call_privacy, kind: regulator, area: "Government rules on recording and AI analysis of consumer calls: state privacy and automated-decision rules (California CPPA), all-party consent rules, HIPAA guidance for healthcare calls, FTC lead-generation and telemarketing rules", actors: "California CPPA, HHS OCR, FTC, state attorneys general", core: false}
owner_marks: []
```

# MCHX — Marchex, Inc.
_Researched 2026-12-02. Nasdaq: MCHX. CIK 0001224133. Based in Seattle, WA. Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** Q3 2026 on 2026-11-10.
- **Next print:** Q4/FY2026 and the first 2027 outlook, about early March 2027.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** Marchex, Inc. AI conversation intelligence for multi-location businesses, plus AI-verified pay-per-outcome customer acquisition through Archenia (acquired 2026-07-01, related-party).
- **Products that make an item MCHX news:** Marchex Engage (Sales and Service; Engage for Service), Agent Behavior and Agent Performance Suite, Marketing Edge, the AI Voice Agent, Archenia Qualified Lead.
- **Unnamed customers.** Marchex rarely names customers ("a major automotive OEM", "one of the largest auto repair service providers"). These are still named-type counterparties for grading; never guess the name.
- **Transcription errors:** "MarchX" and "Arcania" in transcripts mean Marchex and Archenia.

## What the stock trades on
1. **`outlook_2027`: the 2027 outlook.** Q3 2026 revenue $16.0M (bottom of the $16.0-16.5M guide; slight miss), adjusted EBITDA $2.4M, GAAP net income $1.3M; Q4 guide revenue of at least $15.0M and adjusted EBITDA $2.3-2.5M. Management talks of a path to a more than $100M revenue business.
2. **`oem_dealer_programs`: OEM and dealer programs.** A major automotive OEM approved Engage for Service for its dealer portal and co-op funds (2026-10-27); a 2025 OEM program opened about 3,000 dealerships; Solera integration (2026-02-25).
3. **`ai_voice_agent`: AI Voice Agent.** An advertising and media customer went commercial after a paid pilot (about $400K annualized, more than $200K incremental expected in 2027); paid pilots under discussion with several large enterprises.
4. **`archenia`: Archenia.** Consideration $10M of 6% convertible notes at $1.80 (thirds at 12, 18 and 24 months) plus earn-outs of up to 4M Class B shares; gross margin fell about 3 points to about 51% on lead media costs; an earn-out calculation error led to a disclosure-controls weakness.
5. **`concentration`: customer concentration.** Top 5 customers about 36% of 2025 revenue; Customer A 11-12% of 1H 2026 revenue; top 100 about 90%.
6. **`legal_regulatory`: legal and regulatory.** TCPA consent and revocation rules (effective about 2026-11-25), AI-voice rules, CIPA wiretap suits against AI call-analytics vendors; Telmetrics settlement installment.
7. **`control`: control.** Russell Horowitz holds 100% of Class A (25 votes each), about 75% of voting power; Travis Fairchild named President in November 2026.

## Materiality bases
- **Revenue base B = $64.0M** (Q3 2026 × 4).
  - **Tiny line:** $640K (1%). **Lead line:** $6.4M (10%).
- **Not small-base** (B ≥ $25M), but microcap: a $200K-$1M ARR win is material. A named or OEM-level program with no value is a binding named counterparty: 70-78.
- **Dilution:** note conversions at $1.80 and earn-out shares (up to 4M) are dilution events (core 4.2.2).

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger.
  - A single deal of $6.4M or more (`floor:lead_order`).
  - A take-private or other buyout proposal (`control`), including one from the controlling holder.
- **Digest (70-89):**
  - Same-day results (floors 80); extract revenue against the guide, Archenia contribution, gross margin, adjusted EBITDA, cash and the 2027 outlook.
  - OEM portal approvals, certified-vendor status and dealer-program expansions (`oem_dealer_programs`): 70-80 when binding.
  - Pilot-to-commercial conversions with a figure (`ai_voice_agent`).
  - Loss, renewal or expansion of Customer A or a top-5 customer.
  - Earn-out share issuances, note conversions and controls remediation steps (open items resolve at floor 80).
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Single dealer-group or franchise expansions with no value: 55-68, `group:mchx_dealers`.
  - Trade-show appearances with a product announcement but no customer.
- **Reject (below 40):** NADA Show booths, webinars, awards, marketplace listings and figure-less AI releases (core section 7 noise line); "AI in dealerships" listicles; stock-quote spam (under 20).

## Always surface (floors)
Core floors apply as written. Marchex lifts:
- **A CIPA or TCPA suit or ruling naming Marchex:** core `legal` (disclosed probe 80+; suit 30-55 for procedural steps, more with dollars).
- **Related-party transactions with the controlling holder:** at least 70.

## Noise patterns
- **Competitor blogs and comparison pages** (Numa, Invoca, CallRail, G2): out of scope unless they report a Marchex account change.
- **Syndicated copies** of Business Wire and GlobeNewswire releases are duplicates.

## Catalyst calendar
- **Q4/FY2026 results and the first 2027 outlook** (`outlook_2027`): about early March 2027.
- **2027-05-17:** Telmetrics settlement installment of $500K (`telmetrics_installment`).
- **July 2027:** first tranche of the Archenia convertible notes (`notes_tranche1`).
- **Controls remediation** (`controls_remediation`): expected by the 10-K.

## Customers, programs, agencies & counterparties
- **Automotive (key):** unnamed OEM dealer programs; dealer groups; Solera and DealerSocket integrations.
- **Auto services (key):** an unnamed national repair chain (several hundred franchise locations, 2026-02-17).
- **Home services, advertising and media:** Customer A (unnamed); the AI Voice Agent customer (unnamed).
- **Partners:** Solera, Salesforce, Microsoft (Azure Marketplace), Adobe, Google.

## Competitors & read-through
- **Covered rivals:** Twilio (TWLO; named in Marchex's 10-K), SoundHound (SOUN), NiCE (NICE), Five9 (FIVN) and Crexendo (CXDO). An item naming Marchex and any of them is direct involvement for both.
- **Conversation intelligence and call tracking:** Invoca, CallRail, CallSource, CallTrackingMetrics, EZ Texting, Google Ads call tracking.
- **Dealer software and AI:** Cox Automotive, CDK Global, Reynolds and Reynolds, Tekion, Numa, Toma, Impel. Their news counts here only when it names Marchex or a sheet account (core section 9).
- **Lead generation:** QuinStreet, MediaAlpha, EverQuote.

## Source coverage gaps
Grader-facing facts only.
- **Channels:** Marchex releases (Business Wire through mid-2026, GlobeNewswire since; both block Workers, so the IR feed or the Nasdaq press feed), `edgar_mchx`, decks.
- **Unnamed counterparties** are the norm in Marchex releases; never search for or supply the name.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **Annualized vs incremental.** "About $400K annualized, more than $200K incremental" are two different figures; never add them.
- **Unnamed counterparties are never a discount** (core 4.2.1 anonymous-counterparty rule).
- **Related-party optics.** State the related-party status of Archenia transactions as a fact, without commentary.
