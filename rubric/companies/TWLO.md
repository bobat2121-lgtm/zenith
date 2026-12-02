```yaml
ticker: TWLO
name: Twilio Inc.
as_of: 2026-12-02
asset_class: operating
filer_type: domestic_10k            # 10-K / 10-Q / 8-K; CIK 0001447669
fiscal_year_end: 12-31
last_print: 2026-10-29              # Q3 2026
next_print_expected: 2027-02-mid    # Q4/FY2026 and the first 2027 guide; not announced
currency: USD
fx_as_of: n/a                       # base in USD; 36% of revenue is outside the US
base_usd: 6240000000
base_basis: "Q3 2026 revenue $1.56B x 4 (Twilio guides FY2026 as a growth rate; the Q4 2026 guide is $1.595-1.605B)"
alt_base: false
tiny_usd: 31200000                  # 0.5% of base (base > $100M)
lead_usd: 624000000                 # 10% of base
unit_base: n/a
shares_outstanding: null            # not captured; take the latest 10-Q cover count before buyback or dilution math
market_cap_usd_approx: null         # compute from the share count and the event-date close
terms: ["Twilio", "Twilio Inc", "SendGrid", "Twilio Segment", "Twilio Flex", "Twilio Verify", "ConversationRelay", "Conversation Relay", "Stytch"]
aliases: ["$TWLO", "NYSE: TWLO", "Twilio SendGrid"]
match_traps:
  - {term: "Segment", case: sensitive, rule: "Twilio Segment only beside Twilio or CDP context; the common word never"}
  - {term: "Flex|Verify", case: sensitive, rule: "Twilio products only beside Twilio; Flex Ltd (FLEX) and the common words are off_entity"}
  - {term: "Agent Connect", case: insensitive, rule: "Twilio's agent SDK only beside Twilio"}
removed: []
thesis_drivers: [organic_guide, voice_ai, large_deals, carrier_fees, model_platforms, capital_return, regulation]
open_items:
  - {id: q4_organic_guide, desc: "Q4 2026 revenue against the $1.595-1.605B guide (11-12% organic) and the first 2027 organic growth guide", expires_at: 2027-02-28}
  - {id: buyback_700m, desc: "About $700M left on the $2.0B buyback authorization through 2027-12-31: completion, extension or a new authorization", expires_at: 2027-12-31}
group_keys: [twlo_voice_ai, earnings_calendar]
key_customers: [Sierra, ElevenLabs, Gong, Eltropy, Ushur, Bland AI, unnamed marketing-automation platform (nine-figure renewal), unnamed health insurer (eight-figure Conversation Layer deal)]
anchor_holders: []
# industry_links drafts, held until core.md has the industry ladder (until then INDUSTRY stays {}); uncomment them in a candidate overlay, never in a live sheet before then:
# industry_links:
#   - {id: fcc_ai_voice, kind: regulator, area: "Rules on AI-generated voice calls, robocalls and messaging (TCPA consent and revocation, AI voice rulings, STIR/SHAKEN, robocall mitigation, Universal Service Fund contributions)", actors: "FCC", core: true}
#   - {id: messaging_rules, kind: regulator, area: "Government rules on business messaging and numbering abroad and on email and text marketing (India TRAI DLT rules, UK Ofcom numbering rules, CAN-SPAM and Telemarketing Sales Rule enforcement)", actors: "TRAI, Ofcom, FTC", core: false}
#   - {id: ai_policy, kind: policy, area: "Rules on AI agents in customer communications: EU AI Act transparency duties for conversational AI, US state AI laws, FTC rules on AI impersonation", actors: "European Commission, FTC, US state legislatures", core: false}
owner_marks: []
```

# TWLO — Twilio Inc.
_Researched 2026-12-02. NYSE: TWLO. CIK 0001447669. Based in San Francisco, CA. Fiscal year ends Dec 31. AI Applications segment._
- **Last print:** Q3 2026 on 2026-10-29 ([release](https://www.twilio.com/en-us/press/releases/twilio-announces-third-quarter-2026-results)).
- **Next print:** Q4/FY2026 and the first 2027 guide, about mid-February 2027; not announced.

Bands, floors, the dilution math, freshness and duplicate rules come from the core rubric.

## Identity & matching
- **Legal entity:** Twilio Inc.
- **Products and units that make an item TWLO news:** Programmable Messaging and Voice, SendGrid (email), Verify, Segment (CDP), Flex (contact center), Conversation Relay, Agent Connect, the Conversation Layer (Orchestrator, Memory, Intelligence), Branded Calling, Stytch (identity for AI agents, acquired 2025-11-14).
- **Context guards:** see `match_traps`. Segment, Flex and Verify are common words.

## What the stock trades on
1. **`organic_guide`: organic growth and its guide.** Q3 2026 revenue $1.56B (+20% reported, +16% organic; organic excludes $53.1M of A2P fee revenue). Q4 guide $1.595-1.605B (11-12% organic). The stock fell more than 15% after hours on 2026-10-29 on the soft Q4 organic guide despite a beat. FY2026 guidance: 20% reported and 15% organic growth; non-GAAP operating income and free cash flow of $1.19-1.20B each.
2. **`voice_ai`: voice AI.** Voice AI revenue grew more than 60% (Q4 2025); self-serve voice more than 50% (Q2 2026). DBNE 114% (Q3 2026).
3. **`large_deals`: large deals.** The largest deal in Twilio's history, a nine-figure renewal with an unnamed marketing-automation platform (Q4 2025); an eight-figure Conversation Layer deal with an unnamed health insurer (Q3 2026); seven-figure deals with Gong, Ushur and Eltropy; Sierra and ElevenLabs as customers.
4. **`carrier_fees`: carrier fees and channel economics.** US A2P fee increases (T-Mobile 2026-01-19, AT&T 2026-04-01, Verizon 2026-05-01) inflate reported revenue and cost about 200 bps of gross margin; Meta's WhatsApp repricing (2026-10-01) and token-billed Business Agent.
5. **`model_platforms`: model and platform partners and threats.** OpenAI (Realtime voice; its Presence platform, launched 2026-07-22, is the main disintermediation risk), Anthropic, Microsoft (multi-year partnership, 2025-05-14), AWS (hosts the "substantial majority" of infrastructure), Google, ElevenLabs, Deepgram (Twilio invested, 2026-01-13).
6. **`capital_return`: buybacks.** $2.0B authorization, about $1.3B done, about $700M left through 2027-12-31.
7. **`regulation`: messaging and voice regulation.** FCC TCPA and AI-voice rules, 10DLC registration, STIR/SHAKEN.

## Materiality bases
- **Revenue base B = $6,240M** (Q3 2026 × 4; Twilio guides the year as a growth rate).
  - **Tiny line:** $31.2M (0.5%). **Lead line:** $624M (10%).
- **Large-cap grouping applies (B > $1B).** Named customer deals below $31.2M (most seven-figure and eight-figure wins) go to `group:twlo_voice_ai` at 55-68 when they are single announcements; inside a results item they are results context.
- **Carrier fees:** A2P pass-through revenue is excluded from organic growth; never treat a fee-driven revenue rise as organic.

## Event ladder for this name
Use the core ladder and the core section 7 AI Applications lines.
- **Lead (90-100):**
  - Results with a core Lead trigger (a 10% move in a guide midpoint, a withdrawal, a 20% miss).
  - A single deal of $624M or more (`floor:lead_order`).
  - A buyout agreement or bid for Twilio; a divestiture of Segment or another unit at or above 25% of market cap.
- **Digest (70-89):**
  - Same-day results (floors 80). A change to the organic growth guide is a guidance change (core section 3, software results); extract organic growth, DBNE, voice and voice AI growth, A2P fee revenue, free cash flow and buybacks.
  - Named deals of $31.2M or more by core 4.2.1.
  - New buyback authorizations of 5% of market cap or more (70-80), acquisitions and divestitures (`deal`).
  - An FCC final rule or ruling that names Twilio, or a carrier fee change Twilio itself announces with a figure (`carrier_fees`).
  - A platform partnership that passes the core section 7 substance test.
  - CEO or CFO changes (CEO Khozema Shipchandler).
  - Earnings-date notice: fixed at 75.
- **Borderline (40-69):**
  - Single named customer deals below tiny: 55-68, `group:twlo_voice_ai`.
  - Changelog product releases with a GA date but no customer.
- **Reject (below 40):** SIGNAL keynotes, Gartner Magic Quadrant placements, partner badges, marketplace listings and figure-less AI feature releases (core section 7 noise line); changelog entries without a GA or pricing change; stock-move pieces (under 20).

## Always surface (floors)
Core floors apply as written. Twilio lifts:
- **Loss of a named large customer** (a Sierra or ElevenLabs move to another provider): `money` bad news, at least 70.
- **Major Twilio outages or security incidents** that Twilio confirms: core `legal` cyber line (8-K 1.05: 75-90).

## Noise patterns
- **Changelog volume.** The Twilio changelog is high volume; only GA launches, pricing or fee changes and AI releases with a named customer or figure rank.
- **Carrier fee bulletins** that restate known fees: duplicates of the first notice.
- **CPaaS peer results** (Sinch, Bandwidth, Infobip) are out of scope unless they name Twilio.

## Catalyst calendar
- **Q4 2026 results and the 2027 guide** (`q4_organic_guide`): about mid-February 2027.
- **Buyback** (`buyback_700m`): authorization runs to 2027-12-31.
- **US Branded Calling:** no GA date (private beta); GA would be product news.
- **SIGNAL 2027:** about May 2027; promotional unless it carries figures.

## Customers, programs, agencies & counterparties
- **AI-native customers (key):** Sierra, ElevenLabs, Bland AI, Eltropy, Ushur, Meera AI, Gong.
- **Enterprise:** HUGO BOSS, Rivian, PGA of America, KPN, Grubhub, Nestle.
- **Public sector:** through Carahsoft (GSA MAS, NASA SEWP V); not a material driver.
- **Suppliers and partners:** AWS, Microsoft, Google, Meta (WhatsApp), AT&T, Verizon, T-Mobile, Deepgram, ElevenLabs.

## Competitors & read-through
- **Covered rivals:** NiCE (NICE), Five9 (FIVN), SoundHound (SOUN), Crexendo (CXDO) and Marchex (MCHX); Twilio's 10-K names it as a competitor of Marchex's. An item naming Twilio and any of them is direct involvement for both.
- **CPaaS:** Sinch, Bandwidth, Infobip, Telnyx, Vonage, Plivo, Bird.
- **Platforms:** OpenAI (Presence), Salesforce (Agentforce), Amazon Connect and AWS End User Messaging, Microsoft, Google, Meta.
- **Everything else is `out_of_scope`.**

## Source coverage gaps
Grader-facing facts only.
- **Channels:** Twilio IR releases and press room, `edgar_twlo`, decks and shareholder letters. The changelog is high volume and mostly noise.
- **Named customers** often appear only in the shareholder letter or call; grade them inside the results item.
- Missing coverage is never `insufficient_evidence` for an item that did arrive.

## Grader notes
- **Reported vs organic.** Always state organic growth separately; A2P fee revenue and acquisitions are excluded from it.
- **DBNE, active accounts and revenue are different figures.**
- **Unnamed customers.** Never name the nine-figure customer; it is unnamed in every primary source.
