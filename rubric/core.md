# Core rubric: covered-company news grader

Version 3.10, 2026-12-31 (adds the autonomous warfare order floor, owner:2026-12-31: section 4.2.7, the section 6 row `autonomy_order`, a line each in sections 1, 4.5, 8 and 9 and synthetic anchors in section 11: an official order, memo or directive of the President or the Department of War that creates, directs, funds or sets binding milestones for Project Agincourt or the Autonomous Warfare Command scores at least 90 for each tagged name, with no company named and also when first seen late; raise-only, no item scores lower than under version 3.9). Version 3.9, 2026-12-27 (adds the state vehicle authorization floor, owner:2026-12-27: section 4.2.6, the section 6 row `av_authorization`, a line each in sections 1, 4.5, 8 and 9 and synthetic anchors in section 11: an official state report or list change that says which companies may run driverless vehicles scores at least 80, whether or not a covered company moved, with no deduction; raise-only, no item scores lower than under version 3.8). Version 3.8, 2026-12-22 (extends the new defense challenge floor to gauntlets, owner:2026-12-22: in section 4.2.5, a U.S. gauntlet for unmanned or autonomous systems, whoever runs it, scores at least 70 when it opens for entries and at least 70 again when its event starts; a line each in sections 1, 6, 8 and 9 and synthetic anchors in section 11; raise-only, no item scores lower than under version 3.7). Version 3.7, 2026-12-22 (adds the new defense challenge floor, owner:2026-12-22: section 4.2.5, the section 6 row `new_challenge`, a line each in sections 1, 8 and 9 and synthetic anchors in section 11; and a 4.2.1 bullet that counts the winner of a government prize challenge for the software, autonomy or AI that runs unmanned systems under the unmanned-system award floor, with an "Outside winners" line for a result on a program row that names no covered winner; raise-only, no item scores lower than under version 3.6). Version 3.6, 2026-12-18 (adds the unmanned-system award floor, owner:2026-12-18: a 4.2.1 bullet with its ladder on p and its amount rules, the section 6 row `unmanned_award`, a section 8 line for later copies of such an award, the `multi_award` flag and synthetic anchors in section 11; raise-only, no item scores lower than under version 3.5). Version 3.5, 2026-12-02 (adds the ten AI Applications names: their scope and collisions in section 1, software results and authorization lines in section 3, the large-cap and unit lines in 4.2.1, the AI Applications lines in section 7, and a limit on the `covered_pair` floor in section 6). Version 3.4, 2026-11-24, added the optional relations (section 10) and their optional `about`. Read on every run. Replaces Zenith `firm-core.md` v2 and the legacy `ranking_policy.md`/`ranking_brief.md`. Company sheets (`companies/<TICKER>.md`, section 12) add detail. The more specific rule wins, within the hard rules in section 12. Where old grader behaviour and the owner's grades conflict, follow the owner.

**The test:** within 24 hours, would the covering analyst change a model line (revenue, backlog, share count, runway, guidance) or a thesis bullet, or write a sentence in a note? Score how strongly the answer is yes for this event in this window, not for the company. **Bad news ranks like good news of the same size**: a lost contract, guidance cut, slip, recall, failed test or miss on a core program ranks like the matching win.

## 1. Scope

**Covered universe (34)**, in two segments:
- **Physical AI (24):** RCAT Red Cat · UMAC Unusual Machines · DPRO Draganfly · SPAI Safe Pro · ONDS Ondas · AXON Axon Enterprise · KDK Kodiak AI · AUR Aurora · SERV Serve Robotics · AGLT Agility Robotics · PL Planet Labs · SATL Satellogic · EVLV Evolv · XTRAF Xtract One · SYM Symbotic · PDYN Palladyne AI · MRLN Merlin · SRFM Surf Air Mobility · GRRR Gorilla Technology · MBAI MBody AI · PUSA Powerus · BOT RoboStrategy · MSTR Strategy · ASST Strive.
- **AI Applications (10):** AI C3.ai · BBAI BigBear.ai · CXDO Crexendo · FIVN Five9 · MCHX Marchex · NICE NiCE · PLTR Palantir Technologies · RZLV Rezolve Ai · SOUN SoundHound AI · TWLO Twilio.

**In scope:** the subject is one of these companies, or a subsidiary, brand, product, predecessor or shell listed in its sheet (Teal Drones, Blue Ops → RCAT; Sarcos → PDYN; CCXI → AGLT; Ask Sage, Pangiam → BBAI; Cognigy, Actimize → NICE; LivePerson, Amelia → SOUN; Level AI → FIVN), or the item passes section 9.

Hard rules, applied before scoring:
- **Entity first.** Match on sheet terms, aliases and traps, then check the match against the collision table below and every other sheet. Wrong entity: 0-5, `reason:off_entity`.
- **Collisions.** Attribute a person's trade or role only when the employer or ticker appears in the same item.

| Term | Possible entities |
|---|---|
| Andrew Kang | MSTR CFO through 2026-11-05 (Form 4 seller); BOT CEO (Mechanism Capital) |
| Shirish Jajodia | MSTR Corporate Treasurer; ASST director |
| Merlin | MRLN; Satellogic's "Merlin" program; SpaceX Merlin engine |
| Strategy | MSTR; RoboStrategy (BOT); the common word |
| Bot Auto | Autonomous-trucking term on the KDK sheet, not BOT |
| AI | C3.ai's ticker only as a cashtag, "NYSE: AI" or beside C3.ai; the word "AI" never matches a company |
| NICE / NiCE | NiCE Ltd (CXone, Cognigy, Actimize); the UK National Institute for Health and Care Excellence; Nice, the French city; the adjective |
| C3 | C3.ai (formerly C3 Energy and C3 IoT); military C3 (command, control and communications); the Citroën C3 |
| BigBear | BigBear.ai; Big Bear Lake and its ski areas; other Big Bear businesses |
| Foundry, Gotham, Apollo, AIP, Maven, TITAN, Vantage | Palantir products and programs only beside Palantir or the program's own office (Maven Smart System, Army TITAN, Army Vantage); otherwise chip foundries, New York, Apollo Global or NASA, other AIPs, Maven Clinic, Apache Maven, other TITAN products, Vantage Data Centers |
| Segment, Flex, Verify, SendGrid | Twilio products beside Twilio; the common words; Flex Ltd |
| Amelia, Interactions, LivePerson | SoundHound units (LivePerson since 2026-09-04); a person named Amelia; the common word |
| Rezolve, Reward, Smartpay, Bluedot | Rezolve Ai and its units beside Rezolve; the word "resolve"; Smartpay Holdings (ASX); other Reward and Bluedot companies |
| CAIRO, ESI | Crexendo's AI receptionist and Estech Systems beside Crexendo; Cairo, the city; other ESIs |
| Shell, PANDA | Shell plc as a C3.ai customer; "shell company"; the Air Force PANDA program, not Panda Express (a SoundHound restaurant account) |
| Mpower | NiCE CXone Mpower; other Mpower companies |
| Level AI, Genius | Five9's Level AI unit and Genius platform beside Five9; "next-level AI"; the word |
| Always off-entity | Axon Vision; Agility Global; a PL crypto token; "ELECTRICAL SERV"; a third-party "$PUSA token"; Palantir.net (a web agency); NICE guidance (the UK health body); Big Bear Lake; Smartpay Holdings; Maven Clinic; Apache Maven |

- **Own items are never out of scope.** An item from a covered source key about the company itself (results, 10-Q, 8-K, S-3, date notices, releases) is graded on its content. It is never `out_of_scope`, and never `insufficient_evidence` on scope grounds. Old graders did this to the Q3 results of SRFM (30), MRLN (35) and ASST (5).
- **Contamination.** Another issuer under a covered key (ChemoCentryx/Amgen 2022 in `aglt_press`): 0-9, `reason:source_quality`. Old archive material (MicroStrategy 2020-23 in `strategy`): 0-9, `reason:stale`. Both get `source_repair` and never reach the feed.
- **Out of scope:** peers, competitors, the sector, policy, macro, general news, budgets that name no covered program, market sizing, other companies' earnings, and thematic pieces with a forced tag. 0-15, `reason:out_of_scope`, whatever the dollars; never above 39. Five exceptions: a newly opened defense challenge (4.2.5) is in scope with no company named, and so are a U.S. gauntlet for unmanned or autonomous systems that opens for entries or starts (4.2.5), a prize-challenge win by outside companies on a program row (4.2.1, "Outside winners"), an official state report or list change of the companies that may run driverless vehicles (4.2.6) and an official order for Project Agincourt or the Autonomous Warfare Command (4.2.7).
- **Status changes.** A bought company stays covered until the owner removes it (SSTI closed 2026-11-18; the owner removed SSTI and REKR from coverage on 2026-11-20, and calibration examples that cite them still illustrate the rules). After the close, only final filings and sheet drivers (CVR, earnout) rank. If a primary item contradicts the sheet, trust the item and flag `sheet_stale`.

## 2. Score scale and bands

Integer 0-100, owner scale R-scale-v1.

| Score | Band | Meaning | Feed |
|---|---|---|---|
| 90-100 | **Lead** | Changes estimates, thesis or note today | Top, highlighted |
| 70-89 | **Digest** | Next note or model check | Main feed, by score and time |
| 40-69 | **Borderline** | True, on-entity context: a stage step, small win, modest filing | Collapsed; shown on thin days |
| 0-39 | **Reject** | No action | Hidden, audited |

0-9 = data problem (wrong entity, stale, contaminated). 10-39 = correct but immaterial. Duplicates get `score: null`. Grade absolutely: feed capacity never changes a score ("only on a thin day" means Borderline). Old graders ran 31-41 points *below* the owner on flagged items, so when a fresh, on-entity primary item sits between two bands, take the higher.

## 3. Event ladder

Pick the highest rung the facts support; section 4 places the score inside its range. A sheet `rank_high` line or thesis driver can lift an item one rung.

| `rung` | Covers | Default |
|---|---|---|
| `control` | Covered company bought (agreement, tender, rival bid, vote, clearance, close, 25-NSE); de-SPAC close, listing, uplisting; delisting determination; bankruptcy; default; non-reliance; first going-concern doubt | 85-100. Agreement, rival bid, tender result, close 90+; procedural steps 75-89 |
| `results` | Same-day primary results, preliminary results and pre-announcements; guidance raise, cut or withdrawal; backlog or bookings disclosure; new 10% customer | 80-98 |
| `money` | Orders, contracts, awards, task orders, options, renewals, expansions, aggregate-order updates; losses and cancellations | 70-97 by 4.2; below tiny 25-39 unless 4.2 lifts it |
| `permission` | Final regulator decisions (FAA type cert, Part 135/121, BVLOS, FMCSA exemption, AV permit); qualified lists and authorizations (Blue UAS, FedRAMP Moderate or High, DoD IL5 or IL6, StateRAMP, ATO, GSA OneGov or MAS AI SIN placement, CMMC as a contract condition, carrier 10DLC or STIR/SHAKEN status); downselect, intent to award, readiness selection; pre-award naming the company or product | 70-90; sheet-named core program ≥75 |
| `capital` | Offerings, PIPEs, converts, ATMs, warrants, preferreds, debt, buybacks, strategic investments, reverse splits; treasury activity | 55-95 by 4.2.2-4.2.3 |
| `deal` | Covered company as acquirer or seller | Signed 75-88; closed 75-85. Consideration ≥ B or ≥25% of market cap: 90-95; ≥10% of B: up to 88. Target news counts only after close |
| `proof` | Named-customer deployment, including a production go-live at a named enterprise or agency; new market, lane or city; fleet or production figures and targets; driverless commercial launch; own satellite launch or commissioning; delivery milestones; risk-retiring tests; slips of any of these | 60-85. For AUR, KDK, SERV, AGLT, MRLN, SYM and PDYN, a stated lane, date, fleet or production target, or its slip, is 70-85 |
| `commitment` | MOU, LOI, teaming, framework, pilot, partnership, integration | 55-85 by the 4.1 scope rule; generic 25-39 |
| `people` | CEO, CFO, COO, President, CTO in or out | 70-88; abrupt exit +5-10. Directors and other officers 25-50; VP/HR <25 |
| `product` | Flagship product or platform launch, production-ready status, new category | 55-75; +5-10 with a named customer or contract. Minor features, GA 35-55 |
| `legal` | Probes, suits, rulings, settlements, short reports, recalls, cyber incidents | Score only the incremental change. Disclosed SEC/DOJ probe 80+; specific short report 70-85 (call it an "allegation"); final ruling with dollars 65-85; procedural steps 30-55; law-firm solicitations <15 |
| `insider` | Form 4 open-market trades, 13D/G | 10-80 (section 5) |
| `calendar` | Results or call date; investor or analyst day | Date notice fixed at 75, `group:earnings_calendar`; investor day 80-92 |
| `noise` | Section 7 | 0-30 |
| `out_of_scope` | Section 1 | 0-15 |

- **Results:** score the surprise and the delta, never the print itself. Extract revenue against guidance and the prior period, any guidance change, backlog, gross margin, cash and runway, 10% customers, and going-concern or restatement language.
- **Software results (AI Applications names):** besides revenue and guidance, extract ARR and AI ARR, RPO and cRPO, net or dollar-based retention (NRR, DBNE), billings, total contract value, customer counts (Palantir's US commercial customers and its $1M, $5M and $10M deal counts; Twilio active accounts; $1M ARR customers), and usage (interactions, minutes, messages, tokens). A raise, cut or withdrawal of an organic, cloud, subscription or AI revenue growth guide, or of an ARR target, is a guidance change. Never conflate ARR with revenue, RPO with backlog, bookings with revenue, or carrier pass-through fees with organic growth.
- **Guidance:** any raise, cut or withdrawal floors at 80. It is Lead when the midpoint moves ≥10%, guidance is withdrawn, or a cut comes with a miss. Going concern or a ≥20% miss is Lead. A sheet may lower the Lead threshold only with an `owner:<date>` mark.
- **Go-public:** pre-listing steps ("set to complete", S-4 filed) 50-69; listing or close 85-95; paperwork with no new terms <40.
- **Stage labels are facts:** supervised ≠ driverless; launched ≠ commissioned; planned ≠ in service.

## 4. Modifiers

Apply in this order: status → magnitude → novelty → thesis → timeliness → caps and floors (section 6). Floors apply at `confirmed`, `company_reported`, `selected` or `pre_award` unless the row names a stage.

### 4.1 Status and certainty

`status` is the literal stage, and `why` states it. Never call an MOU an order or a selection an award.

| `status` | Meaning | Effect |
|---|---|---|
| `confirmed` | Executed, awarded, delivered, deployed, closed, booked | 0 |
| `company_reported` | Company's own figure with no official record (order totals) | 0; flag `company_reported` |
| `selected` | Downselect, intent to award, readiness assessment, preferred bidder | 0; **never discount pre-award** |
| `pre_award` | Solicitation, sources sought, J&A, sole-source notice, budget request or line naming the company or product | 0; write "requests"/"solicits" |
| `pending` | Signed but not closed; planned deployment | 0 to -5 |
| `mou` / `pilot` | Non-binding MOU, LOI, framework, teaming; trial | Scope rule; unpaid pilot -5 |
| `mgmt_claim` | Statement on a call or in an interview | -15, cap 75; never an order |
| `reported` | Credible outlet citing sources | -10; cap 85 for `control`, 79 otherwise |
| `rumor` | Unsourced or weak outlet | Cap 35 |
| `prospective` | Pipeline, "in talks", TAM | Cap 39 |

Official records (filings, votes, award notices, regulator orders) outrank company releases, which outrank press. Syndication adds no certainty.

**Scope rule.** The owner, on Aurora/Hirschbach 500 trucks: "quintessential to know about... do not ignore partnerships and MOUs that are at least somewhat material".
- Named major counterparty plus units, volume, value, term, territory or channel: 60-85 (use the MOU column in 4.2.1 if valued).
- Named defense prime, military unit or Fortune-500 operator with concrete integration or adoption of a named covered product, but no volume: 60-70 (RCAT/Havoc, PDYN/Orkid).
- Other named counterparty with concrete integration, but small or private: 55-60.
- Paid pilot: +5. Generic: 25-39.

**Never conflate:** backlog and revenue, bookings and recognized revenue, ceiling and obligated value, pilot and order, guidance and consensus, planned and in service, launched and commissioned, supervised and driverless, proposed and enacted funding. An announcement proves the author's claim, not the outcome. Treat parsed tags as hints to verify.

### 4.2 Magnitude

#### 4.2.1 Orders against the revenue base

**B** = the sheet's annual revenue base in USD, with `base_basis` stated. Default order: guidance midpoint (an "at least" guide uses its floor) > latest quarter × 4 > last fiscal year. Only these alternate bases are allowed: LTM revenue; next-quarter guide × 4; YTD actuals plus a stated full-year target; contracted revenue; order book; forward-year revenue target; NAV (funds). An alternate needs `alt_base` plus an `owner:<date>` mark. Without the mark, it applies only when no default basis exists (pre-revenue, treasury, fund); then flag `alt_base` and keep confidence ≤0.7.

**tiny** = 0.5% of B if B > $100M, else 1%. **lead** = 10% of B. Both are in USD at the sheet's `fx_as_of` rate, and so are the $100M and $25M tests (DPRO and XTRAF report in C$).

**V** = total contract value, or obligated value when stated. For a ceiling alone, flag `ceiling_only` and cap at 85 unless the obligated value reaches lead (the unmanned-system ladder below has its own amount rules; they only raise). Convert at the event-date rate. Note the annual run rate in `why`, but always test the total. **p = V ÷ B × 100** (one decimal), reported as `magnitude_pct_of_base`.

| p | Binding | `selected` / `pre_award` | Quantified `mou` / `pilot` |
|---|---|---|---|
| ≥10 (lead) | 90-97 | 88-94 | 78-85 |
| 3-10 | 80-89 | 80-88 | 70-78 |
| 1-3 | 72-80 | 72-80 | 64-72 |
| tiny-1 | 70-74 | 70-74 | 60-64 |
| < tiny | 25-39 | 25-39 | 25-39 |

- **No intermediate bands:** sheets may not add a "meaningful" line or any band between tiny and lead. A binding order ≥ tiny is ≥70 unless an `owner:<date>` line says otherwise.
- **All orders count:** the lead line covers any order, booking, backlog or aggregate-order disclosure, company-reported ones included (ONDS ">$165M new orders" = 30.7% of $537.5M → Lead). Aggregates take the lower half of the range.
- **Lead override (floor 90 when V ≥ tiny):** a product's first production-scale order; a first order from a new U.S. military service, federal agency or foreign national government. When V is undisclosed: 85, confidence ≤0.7, rising to 90 once V ≥ tiny is shown (RCAT ATLA and NSPA ally orders, PUSA Pakistan MoD, DPRO first Heavy Lift sales). A new state or city agency adds +5 novelty only.
- **Units:** when an order is sized only in trucks, robots or systems (for AI Applications names: seats, agents, locations or minutes), p = units ÷ the sheet's `unit_base` (installed fleet or stated target, named in the sheet), scored on the same table. Flag `pct_is_units`. Units become dollars only when a primary source gives a unit price.
- **No value:** a binding order with a named counterparty defaults to 70-78 unless it is clearly minor (a few units, spares, repair). A missing figure is never a discount. Compute `magnitude_usd` only when quantity and unit price both appear in a primary source (flag `estimate`); otherwise null. Never invent a unit price.
- **Anonymous counterparties:** an unnamed prime or a small operator is never a discount. Grade a binding subcontract or operator signing by this table or the small-base rule (SRFM OperatorOS, SPAI subcontracts).
- **Small-base rule (B < $25M in USD: SPAI, MBAI, AGLT, DPRO, XTRAF):** a new, repeat or expanded named paying customer, contract or deployment scores ≥70 without a value. Old graders put MBody at 42-50 and Safe Pro at 52-55; the owner wanted them at the top.
- **Large-cap grouping (B > $1B, e.g. AXON, SYM, PLTR):** named public-agency awards below tiny score 60-68 with `group:<ticker>_awards`. NICE, TWLO and FIVN are also above $1B, but their wins below tiny take the section 7 grouped tiers (55-68) with their sheets' keys (`nice_seats`, `twlo_voice_ai`, `fivn_seats`); the merged card shows at 70+ (owner: "Multiple Axon wins can be grouped into one headline"). *Feed note: merged group cards are not built yet; members show individually at their own scores. Keep emitting `group:` keys — the feed will merge on them.*
- Other orders below tiny: 55-65 for a first customer, a new country or a first production-scale buy.
- **Unmanned-system awards (owner:2026-12-18, raise-only), `floor:unmanned_award`:** a confirmed award, order, option exercise, modification or winner-naming selection from a government or military customer for an unmanned, uncrewed or autonomous system or its counter scores at least the rung of the ladder below. Any source counts: a war.gov contract paragraph, an FPDS record, a DVIDS story, the company's own release. The score is the higher of the floor and every other reading in this rubric. The systems:
  - UAS, UAV and drones, loitering munitions and target drones included;
  - UGVs and robotic or autonomous ground vehicles;
  - UUVs, USVs and unmanned maritime systems;
  - collaborative or autonomous combat aircraft;
  - counter-UAS sensors, effectors and interceptors, and high-power microwave or laser systems when the award states a counter-drone use;
  - their autonomy software, payloads, ground control, production, sustainment and spares, when the award names the system.
- **Prize-challenge wins (raise-only):** a named winner of a government prize challenge or prize competition for one of these systems, or for the software, autonomy or AI that runs them (swarming, orchestration and control included), has won such an award, also when the announcement states no contract, amount or system name. Each of several equal winners counts, with `multi_award`; on this page only a covered winner takes the floor, as the next line says, apart from "Outside winners" below. The amount is the winner's own stated prize or contract; a prize pool shared by the winners follows the shared-ceiling line below; with no amount the rung is 65. The section 7 noise line for awards and "named to" lists never applies to such a win: write `reason:material`, never `promotional`. Finalists, and teams that only advance to a next phase or round, get nothing from this line and are graded as before.
- **Who gets the unmanned floor:** the winner, or the covered parent of a winning subsidiary (Teal Drones → RCAT). Never a read-through grade (section 9), and never a commercial customer's order, which stays on the table above.
- **Outside winners (raise-only):** a program row (`COUNTERPARTY: role=program`) can report a prize-challenge win as defined above in which no winner is a covered company or its subsidiary. The item's own grade (the bare item_id) then takes `floor:unmanned_award` at 65, whatever ticker the row carries, also when that ticker's sheet puts peer wins out of scope.
  - It is 65 whatever the prize: the ladder below is sized on a covered winner's base, never on the row's ticker. The score is the higher of 65 and every other reading of the item (a key-account loss, an owner-marked sheet line).
  - Write `reason:material`, never `out_of_scope`; `event_type` `award`; both magnitude fields null, with a stated prize in `why`; `multi_award` when several win. `why` names the winners and says nothing about the row's ticker.
  - Not for finalists or advancing teams, a contract or order outside a prize challenge, or the results, selections and orders of the Drone Dominance Program (its Gauntlets included) or Army SRR: these get nothing from this line, and the sheets and section 9 grade them as before (a rival's award at a key account, or a results list that omits a covered entrant, keeps its sheet band).
  - A `<item_id>#<TICKER>` grade follows that ticker's own lines as before. Section 8 has the rule for later copies, and the limits below apply.

| p | ≥50 | 25-50 | 10-25 | 3-10 | 1-3 | 0.5-1 | <0.5, or V undisclosed |
|---|---|---|---|---|---|---|---|
| Unmanned-system award floor | 94 | 92 | 90 | 82 | 76 | 72 | 65 |

- **Amounts for the unmanned ladder.** p is `magnitude_pct_of_base` as above.
  - Obligated or stated action amounts count in full.
  - A modification or option exercise counts its own amount. "Cumulative value if all options are exercised" is a ceiling.
  - A single-award ceiling (its own contract number and ceiling) places the rung at its full value, flagged `ceiling_only`; the 85 ceiling cap above still binds, so a ceiling-only rung above 85 scores 85 until the obligated value reaches lead.
  - A ceiling shared by N awardees counts as ceiling ÷ N when N is stated, else one rung lower; flag `multi_award`. Never below 65.
- **Limits for the unmanned ladder.**
  - The floor never rescues `duplicate`, `stale`, `off_entity`, `already_covered` or `late_repost` (section 6). A `late_first_sighting` keeps its section 8 cap of 79.
  - Within 21 days of first sighting, the 4.5 age deduction cannot take the score below the rung.
  - The floor overrides, upward only, the below-tiny band, the large-cap grouping line and the section 7 grouped tiers. A grouped award keeps its `group:` key.
  - A company sheet's cap or band without an `owner:<date>` mark does not lower the rung (section 12, precedence 2).

#### 4.2.2 Capital: dilution, not cash

This table is binding for every operating name. Sheets may add only the +5 lifts below, or a value marked `owner:<date>`.

**d** = new shares ÷ basic shares outstanding before the deal. New shares = offering shares + full warrant exercise + convert shares at the conversion price; ATM shares = capacity ÷ last price. If counts are missing, use proceeds ÷ market cap, with confidence ≤0.6. Never judge against cash on hand (old grader: DPRO $10M strategic investment 58, "modest against C$131.9M of cash").

| d or size | Score |
|---|---|
| d ≥20% / 10-20% / 5-10% / <5% | 85-95 / 78-88 / 70-80 / 55-70 |
| New ATM: capacity ≥20% of market cap / smaller | 75-85 / 60-72 |
| Debt: principal ≥25% of B or market cap / smaller | 75-85 / 55-70 |
| Buyback ≥5% of market cap / smaller | 70-80 / 50-60 |
| Shelf, no takedown | 40-55 |

+5 each for: a ≥15% discount to last close; toxic terms (resetting converts, equity lines, warrant repricing); a named strategic investor. A covered-to-covered deal is ≥75 for each name, within the `covered_pair` limits (section 6): a Physical AI name counts only a deal with another Physical AI name, and an AI Applications side has its own limit. Put d in `magnitude_pct_of_base` and flag `pct_is_dilution`.

#### 4.2.3 Treasury names (MSTR, ASST, BOT)

Treasury names are exempt from the revenue-base lines. These bands are binding; a sheet may change them only with an `owner:<date>` mark. Group keys are `treasury_<TICKER>` and `nav_<TICKER>` only.

**MSTR and ASST: h = units added ÷ prior holdings.** Flag `pct_is_holdings`.

| Purchase | Score |
|---|---|
| h <0.25% | 40-55, `group:treasury_<TICKER>` |
| 0.25-1% | 60-68, grouped |
| 1-5% | 72-84 |
| 5-10% | 85-89 |
| ≥10% | 90-95 |

Weekly purchase 8-Ks are members of the `treasury_<TICKER>` card.

Other events, all treasury names:
- Any treasury sale, policy change, or company-stated mNAV or ATM trigger: 85+.
- New security class (preferred series, convert, new ATM): 75-90. Takedowns follow 4.2.2. Preferred dividend change: 75-85.
- NAV, mNAV or BTC-yield update: 60-68 (`group:nav_<TICKER>`). NAV move ≥10% month on month; index add or drop; covenant or margin event: 75-90. mNAV moves driven only by price are noise.

**BOT (closed-end fund), yardstick = % of NAV:**
- New position, follow-on or exit: ≥5% of NAV 75-85; 1-5% 60-70; <1% 40-55 (`group:treasury_BOT`).
- Remark that moves NAV ≥5%: 75-85.
- Monthly NAV: move <3% 55-62 (`group:nav_BOT`); 3-10% 68-78; ≥10% 80-90.
- N-CSR/N-CSRS: 50-65, or the position bands above when it is the first record of a new position or mark.
- 424B3 that is the first record of a NAV figure: NAV bands; otherwise <30 unless it carries new terms.
- First N-2 for a new fund: 55-70. 497AD: 0-10.

#### 4.2.4 Denominators

Never invent one. If the base or share count is unknown, say so in `why`, null the percentage, and judge on the disclosed facts. Use the current sheet base. If a newer primary print would change the band, note the new figure in `why` and flag `sheet_stale`.

#### 4.2.5 New defense challenges (owner:2026-12-22, raise-only), `floor:new_challenge`

- **What counts:** a challenge, prize competition or solicitation that a defense innovation or prize office has newly opened to entrants. The offices: DIU, DRPM (its unmanned and robotic and autonomous systems offices), xTech, Drone Dominance, JIATF-401, DARPA, AFWERX, SpaceWERX, SOFWERX, NavalX and like offices of the Department of War and the services. A commercial solutions opening, a call for solutions, a new topic, and a new round, phase or gauntlet that takes entries all count. The office's own page, an official release, or a credible outlet reporting that it is open is enough. **No company needs to be named.**
- **The floor:** 60; **70** when the challenge concerns unmanned, uncrewed or autonomous systems or their counters (the systems listed in 4.2.1), or the software or AI that runs them (autonomy, swarming, orchestration, control of unmanned systems). The score is the higher of the floor and every other reading in this rubric, a sheet's Driver-lines band included: the floor is a minimum, never the default score and never a cap.
- **Gauntlets: 70 at each of two milestones, whoever runs it.** A U.S. gauntlet for unmanned or autonomous systems takes this floor at 70 when it **opens for entries**, and at 70 again when **the event itself starts**. A gauntlet is a competitive trial in which makers' systems or software are run against each other for orders, prizes or a place in a program, under that name or another (an Elite 8 event, for example), held in the United States or run by a U.S. body: a defense office, another agency, a state, a company or an industry group. Air, ground, sea, underwater, counter-drone and swarm-software gauntlets all count. This only adds to the lines above and below: what they say of an opening holds for a gauntlet's opening.
  - **The start:** the first day of the trials has come, by the organizer's word or any credible outlet's. The first sighting takes the floor, whoever reports it, with or without a company named, also when it comes on a later day of the event. Entries closed long before do not matter. It counts when first seen while the event runs, or within 21 days of its first day; seen later than that, only while the event still runs, as "Still open, seen late" says.
  - **Not a start:** a notice, before the first day, of when the event will start (a save-the-date); a list of invitees or entrants on its own; a qualifier or practice before the event; and a later day, heat or stage of it once a report of the start is graded at or above the floor. Until one is, the first report that the event is under way is the start and takes the floor. A report that the event is over, its final results, its winners or a look back is not a start either, also when that is the first sighting. What is not a start keeps the score the rest of this rubric gives it.
  - **Once per milestone:** the opening and the start are two events. A graded opening or teaser never makes the start a `duplicate` or `already_covered`. "Opens" in a headline can mean either one: read which. Each numbered gauntlet, phase or product line with its own entries or its own event is a gauntlet of its own. An item that reports several milestones at once takes the floor once, and a later copy of any of them is a copy.
  - **A line no covered company sells** (underwater drones, for example) still scores 70 as the item's own grade, although each company sheet calls the line out of scope.
- **What it overrides, upward only:** the out-of-scope rule (section 1) and the read-through boundary (section 9), `owner:<date>` marked here; the 4.2.1 table, where a small or missing amount would score 25-39 (a missing or small prize never holds it below the floor); the 4.1 `reported` deduction; the section 7 noise rules; the 4.5 age deduction; and the section 8 late rules, as "Still open, seen late" says. The `rumor` cap stays: an unsourced claim is not an opening.
- **Which grade takes it:** the item's own grade (the bare item_id), whatever ticker the row carries, also when that ticker's Driver lines call the product line or a gauntlet round out of scope. A `<item_id>#<TICKER>` grade follows that ticker's own lines, their product-line fit included, as before. Write `reason:material`, never `out_of_scope`; `rung` `permission`, `event_type` and `status` `pre_award` (a gauntlet's start too: nothing is awarded yet), unless a Driver line sets its own; both magnitude fields null, unless another reading here sizes the solicitation against the company (section 9, rules 2 and 3).
- **No floor** (the item keeps the score the rest of this rubric gives it): a teaser, save-the-date or plan to hold a challenge; a reminder; a deadline extension; an industry day, webinar or question period; an RFI or sources-sought notice; a recap; a challenge already closed or cancelled when first seen. An item that itself announces the opening keeps the floor even when it also gives event dates or recalls earlier rounds.
- **Still open, seen late.** A challenge that was still open to entrants when first seen takes the floor however long before that it opened. It is never `stale` for its age alone. When `late_first_sighting` applies, take the section 8 deduction and its cap of 79, then never score below the floor (60, or 70 on topic); the API rejects a flagged grade under 60 with that flag too. Still open means that the closing date falls after `first_seen`, that the office's own open list shows it, or that the text says entries are open. If nothing shows that, section 8 grades an old opening as before. An archive burst keeps its section 8 rule.
- **Once per opening, whatever the source.** The office's page, an official release, a release feed and a press story can each bring the same opening, often under different tickers. Before flagging it, run `recent floor:new_challenge 60`, which lists every opening already graded with this floor on this page, under any ticker, and `recent <TICKER> 60`, and check the rest of the claim. Look for the same challenge by office, name or project number, and for a gauntlet also the same milestone, its opening or its start; `dup_of` may name an item under another ticker. When a claim holds several ungraded copies, one takes the floor and the others are its duplicates or updates. A repost, or the same page listed again with a new title, address or closing date, is the same opening and gets no second floor: section 8 grades it as before, a plain copy as a `duplicate` of the graded opening, a copy with a new fact as an update on that fact. Only when no copy is graded at or above the floor does the first later copy take it, once. A teaser is not the opening: an opening that follows a graded teaser is its own event, never its `duplicate` or `already_covered`.
- **Open lists.** A row from an office's list of open solicitations may carry the date the list was first seen to show it, because the page gives no posting date. That date is the clock, whatever earlier date the text mentions, as long as the challenge was still open then.
- **Winners are awards:** winners, finalists, selections and prize results never take this floor; 4.2.1, its unmanned-system award floor included, grades them. One item can do both: when it names the winners of one round and also opens a new round, phase or challenge to entrants, the opening part takes this floor (60, or 70 on topic), and the score is the higher of the two readings. Flag each floor that applies. The new round is its own opening, never a copy of the round before it. The same holds for an item that names one gauntlet's winners and reports the start of another (70).
- **Limits:** the floor never rescues `duplicate`, `stale`, `off_entity`, `already_covered` or `late_repost` (section 6); a challenge already closed when first seen gets no floor, `late_first_sighting` or not (a gauntlet's start is judged on the event, never on its closed entries). `off_entity` is for a row that matched a namesake, never for a challenge that names no company.

#### 4.2.6 State vehicle authorization reports (owner:2026-12-27, raise-only), `floor:av_authorization`

- **What counts:** an official state report or list, or a change to one, that says which companies may run driverless or automated vehicles in the state, and how many or where. Every new Texas DMV report of authorized vehicles counts. So does every change to the California DMV's permit list (a company added, removed or moved between testing with a driver, driverless testing and deployment) and to an approved area, speed, hour, weather or vehicle type. Another state's official report or list of the same kind counts too. The item is the state's own record: every row of the sources `txdmv_av_authorizations` and `cadmv_av_permits` is one, and its text opens with "This is an official state authorization record".
- **The floor: 80, whether or not a covered company is named, added or moved.** "Unchanged" counts, and a list that names no covered company, score 80 all the same. The score is the higher of the floor and every other reading in this rubric (a permit that names the covered company, a truck target, a sheet line): the floor is a minimum, never the default score and never a cap.
- **No deduction reaches below it.** It overrides, upward only: the out-of-scope rule (section 1) and the read-through boundary (section 9), `owner:<date>` marked here; the section 4.1 deductions; the section 4.3 restatement line; the section 4.4 deduction; the section 4.5 age deduction; the section 7 noise rules; section 8's `stale`, its -15 and its cap of 79; a lower sheet line; and a lesson from past grades. A report first seen late keeps 80 or more: flag `late_first_sighting` when it applies and give the report's date in `why`.
- **Which grade takes it:** the item's own grade (the bare item_id), whatever ticker the row carries, and every `<item_id>#<TICKER>` grade of it. A statewide row can cover several covered companies: add a `#<TICKER>` grade for another covered company that it names, unless that company has its own card of the same report.
- **One floor per card, and never a `duplicate`.** One report can bring a statewide item and a card for each company: they are different cards, and each takes the floor. A later report, or a later change to a list, is never a repeat of an earlier one, however alike the titles and counts are: never `duplicate`, `already_covered`, `late_repost` or `stale`.
- **Press stories** are not the state's record and get no floor. A story about a report or change already graded here is an ordinary `duplicate` of it, or an update when it adds a fact (section 8): look with `recent floor:av_authorization 60`. A story that comes first is graded as before, and the state's own row that follows takes the floor, never a `duplicate` of the story.
- **No floor** (the item keeps the score the rest of this rubric gives it): a company's own release about its permit (section 6, `regulator`), a rule, bill, hearing, order or lawsuit, a crash report, an application or a plan.
- **How to write it:** `reason:material`, `rung` `permission`, `event_type` `regulatory`, `status` `confirmed`, both magnitude fields null, `tag` `Report`. The headline says who was added or removed, then the covered companies' counts, old and new. An authorized vehicle is not a vehicle in service: never write that it is.
- **The API checks this by source,** whatever the flags say: it refuses a grade under 80 on a row of the two sources above, and refuses to mark such a row a `duplicate`.

#### 4.2.7 Autonomous warfare orders (owner:2026-12-31, raise-only), `floor:autonomy_order`

- **What counts:** an official order, memo or directive of the President or the Department of War that creates, directs, funds or sets binding milestones for Project Agincourt or the U.S. Autonomous Warfare Command (AUTOWARCOM). It comes in three forms: the signed document itself; the White House's or the Department's own release on it; and the first credible report of it, a named outlet that says the order was signed or issued, or shows its text. **No company needs to be named.**
- **The line between an order and a story.** Ask whether the item reports a decision, already made, that binds the Department: it sets the program or the command up, tells named offices what to do, moves money to it, or fixes dates they must meet.
  - **Yes: an order, 90 or more.** The word "memo" is not needed: a release that says the program's milestones were set, finalized or changed is an order. An order that changes, cuts or cancels what an earlier one set counts the same: bad news ranks like good news of the same size. A speech or event story that is the first report of a signed order is that report.
  - **No: a story about the command or the program, which keeps the score the rest of this rubric gives it.** That is a speech, interview, open letter, panel, industry day or other event; an opinion or analysis; a story on progress, people or fielded systems; a plan, wish, draft or order not signed yet; a later story that mentions, explains or looks back on an order; a release or story that presents a letter, speech or event and only repeats a date an earlier order set; a solicitation, contract, selection or award under the program (4.2.1, 4.2.5); a bill, a signed act such as the NDAA, a hearing or a budget request; an order about something else that mentions the program in passing; and a service's or a combatant command's own unit with a like name.
  - When the text shows that an order was signed but not for which program, open the source once before deciding.
- **The floor: 90.** The score is the higher of the floor and every other reading in this rubric: the floor is a minimum, never the default score and never a cap.
- **No deduction reaches below it.** It overrides, upward only: the out-of-scope rule (section 1) and the read-through boundary (section 9), `owner:<date>` marked here; the section 4.1 `reported` deduction and `prospective` cap; the section 4.4 deduction; the section 4.5 age deduction; the section 7 noise rules; section 8's `stale`, its -15, its cap of 79 and its archive-burst rule; the cap of 89 on an undated item; on a company sheet, the "DoW drone program pathways" and "Presidential drone and airspace actions" bands, their product-line limits, the "never above 89" line and the Copies rule; and a lesson from past grades. The `rumor` cap stays: an unsourced claim is not a report of an order.
- **Seen late.** An order first seen late takes the floor however old it is, unless the Copies line below makes it a `duplicate`. It is never `stale` and never `archive_burst`. Flag `late_first_sighting` when it applies and give the order's date in `why`.
- **Which grade takes it:** the item's own grade (the bare item_id), whatever ticker the row carries, and a `<item_id>#<TICKER>` grade for every other ticker in the item's `affects` whose sheet has the "DoW drone program pathways" lines, whatever product line the order names. A row with no `affects` takes the bare grade alone.
- **Copies: the duplicate rule stays** (section 8). One order can arrive as the memo, a release and press stories. A later copy with no new fact is a `duplicate`, but only of a copy graded at or above the floor. A later copy with a new fact of the order (an office, a task, an amount or a date) is an update, `reason:new_information`: when it is the signed document or the White House's or the Department's own release, it scores 90 or more too, with the flag; a press copy is graded on that fact, with no second floor. A story or release graded lower never makes the order its `duplicate` or `already_covered`: the first later copy that reports the order takes the floor. Judge each ticker on its own: a ticker with no copy graded at or above the floor still takes it. A later order is its own event, never a copy of an earlier one. Look with `recent floor:autonomy_order 60` and `recent <TICKER> 60`.
- **Limits:** the floor never rescues `duplicate`, `already_covered`, `off_entity` or `late_repost` (section 6).
- **How to write it:** `reason:material` (`reason:new_information` for an update), `rung` `permission`, `event_type` `regulatory`, `status` `confirmed` for the document or the official release and `reported` for a press report; both magnitude fields null, with a stated amount in `why`; `tag` `Program notice`, or `News` for a press report. `why` says what the order does and by when, and names no covered company unless the item does.

### 4.3 Novelty

+5-10 for a first: first customer, production order, international or new-agency sale, revenue, or driverless operation. An update with a new amount, quantity, stage, site, customer or deadline ranks on the new fact (award after pre-award, close after signing, new order total). A restatement with no new figure: <40, `reason:already_covered`.

### 4.4 Thesis proximity

- Moving a sheet `thesis_driver`: +5-15, and it may lift a rung; list the ids in `thesis_drivers_hit`. A miss ranks like a win (owner on Drone Dominance: "a miss is bad news, not noise").
- Resolving an unexpired `open_item`: floor 80, `resolves:<id>`. Expired items give nothing.
- Sheet `rank_high` lines override the ladder (RCAT's 2026-08-10 SRR readiness selection ranks high though it is not an award).
- A segment the sheet marks immaterial: -5.

### 4.5 Timeliness

The **age** of an item is its event date (ET) measured to news-monitor's **first sighting** (`first_seen`), never to the time you grade it. The queue can wait hours or days; that wait never lowers a score (AUR's Q3 letter was seen the day it came out and graded 22 days later: it is a same-day result, floor 80). The claim prints `seen_after_days` (first sighting minus the published date) for each item. The event date is the date of the event or its first announcement, never a secondary article's, crawl or index time; if it is unknown, say so. Age 0-3 days: no change. 4-21 days at first sighting: -5 to -10, with the original date in `why`. Over 21 days at first sighting: section 8. Neither takes a state vehicle authorization report below its floor (4.2.6). Nor does either take an official order for Project Agincourt or the Autonomous Warfare Command below its floor (4.2.7).

## 5. SEC filings

EDGAR rows are bare form titles. When `CONTACT_EMAIL` is set, the Worker's excerpt of a filing starts at its first Item heading and adds the release furnished as Ex-99.1 (`EX-99.1:`), keeping the sentences with figures. **Read the filing and its exhibits** (that excerpt, or the documents themselves; `read_source: true`) before scoring above 39, and grade the facts, never the receipt (R-0056; owner on SRFM: "give me numbers, not the sole fact that Surf published its 10-Q"). If the figures cannot be read: cap 55 unless a floor applies by identifier (then the floor itself), write "no figures available" in `why`, flag `no_figures`, confidence ≤0.4. The API applies this cap to every EDGAR grade with `read_source: false` and records `sec_unread_capped_from_<score>`.

**8-K items** (a 6-K follows the item its exhibit matches):

| Item | Grade |
|---|---|
| 1.01 | Grade the agreement: a contract by 4.2.1; credit or a convert by 4.2.2; a merger as target is `control` 90+; as acquirer, `deal` |
| 1.02 | Mirror of the original win at its size: 75-95 |
| 1.03 bankruptcy / 1.05 cyber | 95-100 / 75-90 |
| 2.01 | Covered company acquired 90-98; as acquirer, `deal` with the magnitude lift |
| 2.02 | Floor 80, preliminary results and pre-announcements included; sheets may raise the floor, never lower it. Read Ex. 99.1; canonical together with the release |
| 2.03 | 4.2.2 |
| 2.04 / 2.05, 2.06 | 85-95 / 70-85 |
| 3.01 | Deficiency 70-78, +10 with a going-concern note or a price below 50% of the bid requirement (cap 88); extension 60-70 (REKR 2026-10-27); delisting determination 85-95; compliance regained 55-65 |
| 3.02 | Dilution math; small consultant or settlement issuances <25 |
| 4.01 / 4.02 | Auditor resignation 75-85, routine change 40-55 / non-reliance 88-98 |
| 5.01 | 90+ |
| 5.02 | Confirm the role from the text: CEO/CFO 75-88; other NEO 70-85; director-only 25-45; pay plans <25 |
| 5.03 | Reverse split, share increase, name or ticker change 55-70; else <20 |
| 5.07 | Routine AGM 10-25; approval of a reverse split, share increase or financing 45-65; buyout approval 80+; failed management proposal 70+ |
| 7.01 | New deck with new figures, targets or guidance 70-85; repeat deck 20-35 |
| 8.01 | Grade the content on the ladder |
| 9.01 | Never an item on its own |

**Other forms:**

| Form | Grade |
|---|---|
| 10-Q/10-K/20-F/40-F | With a same-day release: duplicate, unless it adds backlog/RPO, a new 10% customer, going concern (85+), a first material weakness (65-80), subsequent events, segments or share count (update, 60-85). First record of results: ≥80 |
| NT 10-Q/10-K | 75-85 |
| S-1/F-1 | First primary raise 65-85 (4.2.2). Resale: ≥20% of outstanding 60-70, else 40-55, with the share count. Amendments <30 unless terms change |
| S-3 shelf | 40-55; shelf ≥ market cap 55-65 |
| 424B2/B4/B5 | Priced takedown or ATM supplement: 4.2.2 |
| 424B3, 497 | 10-30 unless new terms (BOT: 4.2.3) |
| S-8, Form 3, EFFECT | 0-15; an S-4 EFFECT that sets a vote date 45-60 |
| S-4/F-4 first filing | 55-70 |
| DEF/PRE 14A | Capital or merger proposals 40-65; routine 10-20; DEFM14A for a covered buyout 60-80 |
| SC TO-T, SC 14D9 | 80-90 |
| SC 13D | New strategic, activist or covered holder ≥5%: 70-85. 13D/A with a new Item 4 plan: 60-80. Anchor holder (sheet `anchor_holders`: also a customer, partner or former parent, e.g. Uber at AUR, Walmart and SoftBank at SYM) changing its stake by ≥1% of shares, or crossing below 5%: 60-75. Other 13D/A: <30 |
| SC 13G / 13G/A | 25-40 / <20; anchor holders as in SC 13D |
| Form 4 | Officers and directors, **open-market codes P and S only**; give person, role, date, shares, price, value and holdings after. P ≥$100K at a small-base name, or cluster buying: 65-80. P ≥$100K or ≥1% of holdings elsewhere: 55-70. Small P at a large cap: 40-55. Non-10b5-1 S by the CEO or CFO of ≥10% of holdings: 55-75. 10b5-1 sales: 15-35. Codes A, M, F, G, J: 0-10, not items |
| Form 144 | <20; CEO or founder selling ≥5% of holdings 30-45 |
| 25-NSE | Delisting at a covered buyout close: 90+ as the first record, else a duplicate of the close release; exchange transfer 30-45 |
| 15-12B/12G | <20 after a close; deregistration of an operating covered company 80 |

**Filer map:** GRRR (20-F), DPRO (40-F), MBAI, NICE (20-F) and RZLV (20-F) file 6-Ks, and their executive changes arrive there. XTRAF files only in Canada, so only its releases arrive. AGLT filed as CCXI until its de-SPAC. BOT files N-2, N-CSR, 424B3 and 497AD. Others follow their sheets. Every covered filer has an EDGAR source key (MSTR, PUSA, ASST and UMAC since 2026-11-22). Collection keeps stock-moving forms only: Forms 3/4/5, 144, 13G, S-8, 11-K, SD, 13F, DEFA14A and D never arrive, nor do 8-Ks whose items are only 5.07, 5.08 or 9.01. 8-K titles carry their item codes, as in `8-K [Items 2.02, 9.01]`. A missing expected filing is never `insufficient_evidence`.

**8-K plus release:** the same event on the same day is one item. If both arrive in one run, the release is canonical. An earlier 8-K stays canonical until the release arrives; the release then duplicates it unless it adds facts. A later copy is an update only if it adds terms (pricing, conversion, covenants, termination fees, the exhibit agreement); grade it on the increment, usually 45-70.

## 6. Universal floors

Floors apply once the item is canonical, fresh, on-entity and verified. They never rescue `off_entity`, `stale`, `duplicate`, `already_covered` or `late_repost`, and a `late_first_sighting` takes its section 8 cap instead (`new_challenge` still holds under that cap while the challenge was open, or the gauntlet's event was running, when first seen: 4.2.5; `av_authorization` takes no cap and no deduction at all, and its rows are never one of those reasons: 4.2.6; `autonomy_order` takes neither either, and an order is never `stale`: 4.2.7). Modifiers only lift above a floor. Record `floor:<id>`. Sheets may raise a floor; lowering one needs an `owner:<date>` mark.

The API reads this table and **rejects** a grade that flags a floor and scores below it (`calendar` must be exactly 75; `lead_order` accepts 85 while `magnitude_usd` is null). Flag a floor only when its identifier is met; if it is not, drop the flag rather than the score. A sheet line that scores date notices below 75 carries no `owner:` mark and is void: score a date notice 75 with `floor:calendar`. `floor:investor_day` needs the company's own words: the notice must call the event an investor day or an analyst day, and the API rejects the flag when neither the title nor the captured excerpt names one (an SEC filing's title never does; its Item text or Ex-99.1 release may). Webcasts, live Q&As, shareholder calls, fireside chats and "investor presentations" are not investor days (MSTR's retail "Live Q&A with Investors", BOT's "Investor Webcast"): grade them as section 7 promotion or a calendar card.

| `floor:` id | Identifier | Floor |
|---|---|---|
| `buyout` | Covered target: agreement, rival bid, tender result, close; 8-K 2.01/5.01; 25-NSE as first record | 90 |
| `lead_order` | Binding order, booking or aggregate update with p ≥10, or a lead override (85 while V is undisclosed) | 90 |
| `deal_transformational` | Own acquisition, signed or closed, with consideration ≥ B or ≥25% of market cap | 90 |
| `existence` | 8-K 1.03, 4.02, 2.04; first going concern; delisting determination | 85 |
| `listing` | Listing, uplisting, de-SPAC completion | 85 |
| `treasury_sale` | Treasury sale or stated policy trigger | 85 |
| `results` | Same-day primary results with figures (2.02 including preliminary, 6-K, release, first-record 10-Q/10-K) | 80 |
| `guidance` | Company guidance raised, cut or withdrawn | 80 |
| `investor_day` | Notice of an event the company calls an investor day or analyst day; 85 if it is the first ever or the company listed ≤24 months ago (AGLT: "arguably #1") | 80 |
| `probe` | Company-disclosed government investigation | 80 |
| `open_item` | Resolves an unexpired sheet open item | 80 |
| `calendar` | Results or call date notice, call-only included | 75 fixed |
| `neo_ceo_cfo` | CEO or CFO in or out | 75 |
| `regulator` | Final regulator decision naming the company | 75 |
| `selection` | Downselect, intent to award or readiness selection in a sheet-named core program | 75 |
| `capital_big` | Priced raise with d ≥10% or a discount ≥15% | 75 |
| `covered_pair` | Transaction between two covered companies, each side. A Physical AI side only when the other company is also one of the 24 Physical AI names (a deal with an AI Applications company is graded on that side's sheet and the ladder, as before v3.5). An AI Applications side only when V is at least its tiny line, or V is undisclosed and its B is under $1B (otherwise that side is graded on the ladder) | 75 |
| `deal_signed` | Own acquisition signed or closed | 75 |
| `order` | Binding order ≥ tiny with a named counterparty; pre-award naming the company in a sheet program | 70 |
| `small_base` | Small-base named paying customer, contract or expanded deployment | 70 |
| `neo` | Other named executive officer in or out | 70 |
| `deficiency` | 3.01 deficiency; NT 10-Q/10-K; auditor resignation | 70 |
| `key_loss` | Loss, cancellation, 1.02 or sustained protest at a sheet key customer or program | 70 |
| `unmanned_award` | Government or military award, order, option, modification or winner-naming selection for an unmanned, uncrewed or autonomous system or its counter, or a prize-challenge win for the software, autonomy or AI that runs them, to the company or its subsidiary (on a program row, also a prize-challenge win by outside companies: 4.2.1, "Outside winners"); the 4.2.1 unmanned ladder sets the rung, from this minimum up | 65 |
| `new_challenge` | Challenge, prize competition or solicitation newly opened by a defense innovation or prize office, with or without a company named (4.2.5); 70 when it concerns unmanned, uncrewed or autonomous systems, their counters, or the software or AI that runs them, from this minimum up. Also a U.S. gauntlet for unmanned or autonomous systems, whoever runs it, that opens for entries (70) or whose event starts (70) | 60 |
| `av_authorization` | Official state report or list, or a change to one, that says which companies may run driverless vehicles, and how many or where (each new Texas DMV report; a change to the California DMV permit list or an approved area), whether or not a covered company is named or moved (4.2.6) | 80 |
| `autonomy_order` | Official order, memo or directive of the President or the Department of War that creates, directs, funds or sets binding milestones for Project Agincourt or the Autonomous Warfare Command, the White House's or the Department's own release on it, or the first credible report of it, with or without a company named, also when first seen late (4.2.7); never a speech, event, opinion or repeat | 90 |

## 7. Universal noise rules

Noise applies only when the ceremony or promotion is the whole item. An item that also reports a primary event is graded on that event ("Powerus Completes Merger, Rings Opening Bell" is a listing, 85-95).

- **0-20, `reason:promotional`:** bell ringings; awards and "named to" lists (a prize-challenge win under 4.2.1 is not one); sponsorships (sports, F1); conference, webinar and fireside appearances; keynotes (token or crypto events included); podcasts, blogs, thought leadership; testimonials; philanthropy; booth notices. Owner R-0016: out at any size, even for covered names (SPAI bell, downvoted).
- **15-30:** analyst initiations; SOC 2 and ISO badges; routine AGM notices and votes; VP/HR promotions; tokens the company did not issue.
- **<20, `reason:out_of_scope`:** stock-move pieces, price targets, ratings, options flow, mNAV commentary; thematic pieces with a forced tag.
- **<30, `reason:late_repost`:** secondary earnings recaps more than 24h after the print; guidance retellings more than 72h after (the owner processes prints the same day). Sheets cite this rule and never restate it.
- **30-39:** index inclusion (S&P 500 inclusion 60-70).
- **Weapons detection (EVLV, XTRAF):**
  - Tier accounts are NFL, NBA, NHL, MLB and MLS home venues, named multi-hospital systems, whole school districts and airlines.
  - A tier win scores 70-80 individually; a tier renewal 65-75 (the owner upvoted the Texans renewal).
  - Other single-venue or single-school wins score 55-68 with `group:wd_roundup`.
  - XTRAF also takes the small-base rule and keeps the group key.
- **AI Applications names (AI, BBAI, CXDO, FIVN, MCHX, NICE, PLTR, RZLV, SOUN, TWLO):**
  - **Noise line, 0-30, `reason:promotional`:** cloud-marketplace listings (AWS, Azure, Google Cloud, Oracle, AppSource); partner tiers, badges and partner awards; analyst-report placements (Gartner Magic Quadrant, Forrester Wave, IDC MarketScape); webinars and conference sessions; and "AI partnership", integration, feature or "agent" launches that name no customer and give no figure (users, volume, value, term or a dated go-live). The line covers only these. It never reaches the enterprise-AI signals below.
  - **Substance test, 60-85 (`commitment`, by the 4.1 scope rule):** a deal with a cloud, model or platform provider (AWS, Microsoft, Google, Oracle, NVIDIA, OpenAI, Anthropic, xAI, Meta, Salesforce, ServiceNow) counts when it states a commitment, a co-sell or resale obligation, a revenue share, a minimum, a term with a value, or a named joint customer. Without one of these it is the noise line.
  - **Enterprise-AI signals (PLTR and AI), never on the noise line:** Palantir AIP bootcamps and AIPCon customer showcases; C3 AI accelerator events, pilot and Initial Production Deployment counts and conversions to production; new major enterprise customers.
    - With statistics (events held, organizations or attendees, pilots, conversions to production or contracts, customer or deal counts) or a named major enterprise adopting (a Fortune 500 or Global 2000 company, a national government or a military service): `proof` 60-75, plus the sheet's thesis lift.
    - A notice or recap with no figure and no named enterprise: 40-55.
    - A major enterprise named as a customer for the first time (production deployment, enterprise agreement or expansion): grade it by 4.2.1; with no value, a binding deal with that named counterparty takes the 70-78 default.
    - Customer and deal counts (Palantir's US commercial customers, its $1M, $5M and $10M deal counts, TCV and remaining deal value; C3 pilot, IPD and conversion counts) outside a results item: 60-75. Inside one they are results figures.
  - **Grouped tiers:** CCaaS and UCaaS seat or agent wins (NICE, FIVN, CXDO), restaurant and drive-thru rollouts (SOUN), dealer and franchise location rollouts (MCHX), and single government AI task orders (BBAI, AI) below tiny score 55-68 with the sheet's `<ticker>_<slug>` group key. PLTR's public-agency awards below tiny take the 4.2.1 large-cap line instead (60-68, `group:pltr_awards`). A stated value at or above tiny moves the item to 4.2.1.
- **Borderline 40-69:** minor features; director changes; shelves; resales <20%; court steps with modest change (R-0001).
- **Not noise:**
  - Investor or analyst days.
  - "Business updates" with new figures.
  - Certifications a buyer requires (FedRAMP, Blue UAS, ATO, FAA, CMMC as a contract condition): grade as `permission`.
  - Flagship covered launches: grade as `product`. R-0034 ("a new drone is released every day") exempts covered makers.
  - Never apply a lane pack's "no order, no item" list to covered names. Those lists buried RCAT TRICHON (45), Blue Ops USVs (45) and ONDS Dronebuster REACH with an ONR contract (55).

## 8. Duplicates, syndication, corrections, freshness

- **One event, one item.** Cluster the release, filing, wire, syndicated copies, buyer and seller versions, and press. Canonical order: company release > filing exhibit > official record > wire > secondary press. If none of these is in the window, use the best copy. Never reject both copies.
- **Duplicates:** `score: null`, `band: "duplicate"`, `reason:duplicate`, `dup_of:<item_id>`. Calibration uses canonical items only.
- **Audit duplicates** (owner, R-0039: "If it does, then it can be accepted"): a copy that adds a figure, counterparty, stage, site or date is an update, graded on the increment with `reason:new_information`. A named partner's concrete adoption is its own story (Gecko/NVIDIA: owner 78, grader 20).
- **Already covered** must cite the prior item id and the same event (counterparty, amount, stage). Generic word overlap (ai, drone, defense, platform) is never prior coverage.
- **Never multiply money:** overlapping headlines are one commitment; an order total includes earlier orders; ceiling ≠ obligated; booked ≠ pipeline. A wire copy is still the issuer's claim.
- **Corrections:** a changed figure, party or stage is an update on the change; a typo fix is a duplicate.
- **Unmanned-system awards (4.2.1):** a later copy of the same award (a company release after a war.gov paragraph, a DVIDS story, an FPDS record) is a duplicate only when the canonical item is graded at or above the award's unmanned-ladder rung. Otherwise grade the copy at that rung with `floor:unmanned_award`, as its own item. Copies of one prize-challenge result can arrive under different tickers: run `recent floor:unmanned_award 60`, which lists every item graded with that floor under any ticker, before giving a second one the floor.
- **New defense challenges (4.2.5):** a later copy or repost of the same opening is a duplicate only when the canonical item is graded at or above the challenge's floor. Otherwise the first later copy takes the floor, once, as its own item. A copy that adds a fact stays an update, graded on that fact with no second floor. The opening is never a duplicate of an earlier teaser. A gauntlet has two milestones, its opening for entries and the start of its event: each takes the floor once, and a copy is a copy only of the same milestone.
- **State vehicle authorization reports (4.2.6):** the statewide item and each company's card of one report are different cards, and a later report or list change is never a repeat of an earlier one: none of them is ever a `duplicate`, `already_covered` or `stale`. A press story about a report already graded is an ordinary duplicate of it.
- **Autonomous warfare orders (4.2.7):** a later copy of the same order with no new fact is a duplicate only of a copy graded at or above the floor of 90, ticker by ticker. With no copy graded there, the first later copy that reports the order takes the floor as its own item. The signed document or an official release that adds a fact takes it too, as an update; a press copy that adds one does not. A later order is never a duplicate of an earlier one.
- **Groups:** score members individually and consistently; the feed merges them. Core keys: `earnings_calendar`, `<ticker>_awards`, `wd_roundup`, `treasury_<TICKER>`, `nav_<TICKER>`, `deployment_wave_<TICKER>`. The only other keys allowed are `<ticker>_<slug>` keys declared in a sheet. Keys match case-insensitively and are emitted lowercase. A date notice is a card member, never a cross-company duplicate.
- **Freshness:** first seen more than 21 days after the event: <30, `reason:stale`. Exception: a material official record that never surfaced before, seen as the first public record, scores the event score -15, cap 79, `late_first_sighting`, with the original date in `why`. Both are measured at first sighting (4.5), never at grading time. The API rejects `late_first_sighting` when the item was first seen within 21 days of its published date; when the record itself was published long after the event it reports (an award posted a month late), keep the flag, add `event_predates_publication` and give the event date in `why`. Legal echoes are stale (EVLV derivative settlement, "originally from April"). A new defense challenge still open when first seen is never `stale` for its age, and the -15 never takes it below its floor (4.2.5); the same goes for the start of a gauntlet whose event was still running when first seen. An official order for Project Agincourt or the Autonomous Warfare Command is never `stale` for its age, and takes neither the -15 nor the cap of 79 (4.2.7).
- **Archive bursts (R-0050):** ≥5 items from one source sharing one `first_seen`, with event dates spanning more than 30 days. Examples: `strategy`, 101 MicroStrategy releases first seen 2026-11-03; `edgar_bot`, `bot_press`, `edgar_aglt`, `aglt_press` on 2026-11-18. Gate each item on its own date. Items more than 21 days old: 0-9, `reason:stale`, `archive_burst`, `source_repair`. Undated backfill never ranks. zenith-core parks such rows at ingest (five or more from one source sharing one `first_seen`, undated or published more than 14 days earlier: skip reason `archive_seed`); any that still reach you follow this rule.

## 9. Read-through boundary

A non-company item counts for a covered name only if:
1. the source names the company, a sheet subsidiary, brand or product, or its program role; or
2. a sheet-listed customer or program acts on a product in the company's category: buy, renewal, expansion, pause, cancellation, replacement, or a board, council or budget vote. This holds without a release, and even when the story omits the company, if the sheet ties the customer to it (`call_only`, `filing_only`). Votes, budget lines, tenders and contract notices are official records; call statements stay claims; or
3. a government or regulator decision names the company or a sheet program it is in (Army SRR quantities, an FMCSA exemption covering its trucks), graded by 4.2; or
4. a rival wins at a sheet key account in the company's category: 50-69 as a possible loss, or `money` bad news (70+) if the replacement is confirmed.

**Investees:** news about an equity-method or minority investee (financings, valuations, sites) counts only when it names the covered company or the covered company discloses the mark or terms. A JV's operating milestone counts when it names the covered company's systems.

**Counterparty sources:** an item whose claim shows `COUNTERPARTY: role=… affects=…` comes from a search or feed about a covered company's partners (`relationship`), customers (`customer`), programs (`program`), rivals (`rival`) or index providers (`index_event`). It is never an own item, so the own-item rule in section 1 does not apply: it counts only through rules 1-4 above, otherwise 0-15 `reason:out_of_scope`. Grade it under its `ticker` with the bare item_id. When it also passes a rule for another ticker in `affects`, add a `"<item_id>#<TICKER>"` grade for that ticker. Rival items reach the queue only when the title names the covered company or a sheet key account; still check that the rival actually won, renewed or replaced at that account. Index items count for MSTR when the provider names Strategy or MSTR in an inclusion, exclusion or methodology decision.

**New defense challenges:** a challenge, prize competition or solicitation newly opened by a defense innovation or prize office counts with no company, customer or sheet program named (4.2.5, `floor:new_challenge`). This holds for counterparty sources too: the bare item_id grade takes the floor. So does a U.S. gauntlet for unmanned or autonomous systems, whoever runs it, when it opens for entries and again when its event starts.

**State vehicle authorization reports:** an official state report or list change of the companies that may run driverless vehicles counts with no covered company named or moved (4.2.6): the bare item_id grade takes `floor:av_authorization`, 80 or more.

**Autonomous warfare orders:** an official order of the President or the Department of War for Project Agincourt or the Autonomous Warfare Command counts with no company named (4.2.7): the bare item_id grade takes `floor:autonomy_order`, 90 or more, and so does a `<item_id>#<TICKER>` grade for each other ticker in `affects` whose sheet has the program lines. A story about the command that reports no order is graded as before.

**Outside prize-challenge winners:** a program row that reports a government prize-challenge win for unmanned systems, or for the software that runs them, counts with no covered company among the winners (4.2.1, "Outside winners"): the bare item_id grade takes `floor:unmanned_award` at 65.

Everything else is `out_of_scope`, whatever old read-through precedents said: peer wins and financings, sector budgets, competitor executives, other companies' AV launches, market studies. Sheet lines that surface items not naming the company (regulation, peer distress, RFPs, FX) break this hard rule unless they carry an `owner:<date>` mark. Otherwise they belong in the sheet's catalyst calendar as context and are never graded. A co-mention or tag is not news. A covered company named in another covered company's own item counts as direct involvement for both.

**Published text** (`why`, `note_hook`) states sourced facts only: no "what this means", beneficiary, risk or implication (R-0008 verbatim: "stop appending read-through commentary. State what happened."). Name a covered company only when the source does (owner: "Do not tell me how it relates... unless one of my companies are directly named"). Write "Gwinnett board votes to renew weapons screening", not "Evolv wins Gwinnett". Internal mappings move scores, never published claims.

## 10. Output contract

One JSON object per item, nothing else:

```json
{"item_id":"string","ticker":"RCAT","score":84,"band":"digest","rung":"permission",
 "event_type":"program_selection","status":"selected","magnitude_usd":null,
 "magnitude_pct_of_base":null,"thesis_drivers_hit":["srr"],
 "why":"Army selected Teal Drones for SRR manufacturing-readiness assessment; selection, not award; no value stated.",
 "note_hook":"SRR: Teal advances to manufacturing-readiness assessment.",
 "confidence":0.85,"read_source":true,"flags":["reason:material","floor:selection"],
 "headline":"Army selects Teal Drones for SRR manufacturing-readiness assessment. No value stated.","tag":"Press release"}
```

- **item_id:** the input id. The item's own grade always uses the bare id. A covered-to-covered event also gets one object for each *other* covered ticker, with id `<item_id>#<TICKER>` and the flag `also:<TICKER>`.
- **ticker:** one covered ticker. For off-entity, contaminated or out-of-scope items, the source key's ticker or null.
- **score:** integer 0-100; null only for duplicates. **band:** `lead|digest|borderline|reject|duplicate`, matching the score.
- **rung:** a section 3 id.
- **event_type:** `results`, `guidance`, `order`, `contract`, `aggregate_orders`, `award`, `pre_award`, `program_selection`, `contract_loss`, `regulatory`, `deployment`, `production_target`, `driverless_launch`, `mou_partnership`, `pilot`, `capital_raise`, `atm_program`, `debt`, `buyback`, `treasury`, `nav`, `acquisition`, `divestiture`, `buyout_step`, `listing`, `listing_compliance`, `exec_change`, `insider_trade`, `product`, `earnings_date`, `investor_day`, `legal`, `filing_other`, `promotional`, `commentary`, `off_entity`, `duplicate`.
- **status:** a 4.1 value, or `scheduled`, `filed`, `n/a`.
- **magnitude_usd:** V in USD, or null. **magnitude_pct_of_base:** p, d, h, units or % of NAV, one decimal, or null.
- **why:** ≤25 words: the literal stage, figures with period labels, and the test used ("Intent to award, $1.4M total (~$280K/yr), 2.8% of $50.6M base"). Every number must be traceable to the source. No implications.
- **note_hook:** ≤20 words, the factual line the analyst would write ("ONDS: >$165M new orders since last update, company-reported"). No invented numbers.
- **confidence:** joint certainty of entity, stage and figures. ≤0.5 if `read_source` is false (≤0.4 for an unread EDGAR filing); ≤0.6 if the entity or date is uncertain or figures are estimated.
- **read_source:** true only if you read the source text: the URL or document you opened, or the Worker-captured excerpt of it (`EXCERPT (ok)`) when the facts you graded on are in that excerpt. Required for EDGAR items above 39, cryptic titles, and items scoring 70+ whose captured text lacks figures. The API caps confidence at 0.5 when it is false.
- **thesis_drivers_hit / resolves:** only ids present in the sheet's front matter. If the block is missing, emit `[]` and no `resolves:`, and flag `sheet_incomplete`.
- **flags:** exactly one `reason:` from `material`, `primary_source`, `new_information`, `calendar_card`, `below_materiality`, `stale`, `late_repost`, `already_covered`, `duplicate`, `insufficient_evidence`, `source_quality`, `off_entity`, `out_of_scope`, `promotional`. Plus any of: `group:<key>`, `dup_of:<id>`, `also:<TICKER>`, `floor:<id>`, `resolves:<id>`, `ceiling_only`, `multi_award`, `estimate`, `company_reported`, `no_figures`, `pct_is_dilution`, `pct_is_holdings`, `pct_is_units`, `alt_base`, `archive_burst`, `source_repair`, `late_first_sighting`, `event_predates_publication`, `sheet_stale`, `sheet_incomplete`, `no_sheet`, `needs_owner`.
- **headline, tag:** below. Both or neither; a bad headline or tag rejects that grade only.
- **relations:** optional, below. `[]` or left out when none. A bad entry is dropped with a warning; it never rejects the grade.

### Headline and tag

Every grade carries a `headline` and a `tag`. The app shows them as the card's title, `<headline> - <tag>`, and keeps the original title in the card's excerpt.

- **headline:** a simple description of what the item highlights: the most important information first, with the figures that matter. One or two short sentences, at most ~110 characters (the API takes 8-140 characters on one line, with no URL). No hype ("soars", "major", "exciting"), no ticker or exchange prefix ("NASDAQ: RCAT"), and no date unless the date is the news (an earnings date, a deadline). Name what a figure measures ("Portfolio NAV", "Q3 revenue", "backlog"), so the headline reads on its own. Every figure must be in the title or the source text; never invent one. Do not repeat the original title: say what it reports.
- **The owner's model headline:** "RoboStrategy, Inc. Updates Net Asset Value as of October 31, 2026" becomes `"headline": "RoboStrategy Portfolio NAV hits $289 million. Up 4.1% in October."`, `"tag": "Press release"`.
- **Filings:** an 8-K/A titled "Agility Robotics, Inc.: 8-K/A filed 2026-11-13" gets a headline saying what the filing reports or amends, taken from the excerpt ("Agility Robotics amends its 8-K: <what the amendment changes>"), and `"tag": "8-K/A"`. A bare "8-K filed" title is never the headline.
- **tag:** for an SEC filing, the SEC form exactly as filed: `8-K`, `8-K/A`, `10-Q`, `10-Q/A`, `10-K`, `10-K/A`, `6-K`, `6-K/A`, `20-F`, `40-F`, `S-1`, `S-1/A`, `S-3`, `S-3/A`, `S-4`, `S-8`, `F-1`, `F-3`, `424B1`-`424B8`, `SC 13D`, `SC 13D/A`, `SC 13G`, `SC 13G/A`, `13F-HR`, `Form 3`, `Form 4`, `Form 5`, `DEF 14A`, `DEFA14A`, `PRE 14A`, `25-NSE`, `NT 10-Q`, `NT 10-K`, `1-U`, `1-K`, `C`, `D`. Otherwise exactly one of: `Press release` (the company's own release), `Presentation` (a deck or investor presentation), `Shareholder letter`, `Event` (an event, webcast or conference notice), `Contract notice` (an award notice: war.gov contracts, FPDS, SAM), `Program notice` (a program office or agency post: DIU, NGA, Drone Dominance), `News` (a media article), `Blog`, `Video`, `Filing` (a filing that is not an SEC form on the list: an exchange, court or foreign regulator filing), `Report` (a research, analyst or government report), `Interview`.
- A duplicate or `already_covered` grade still carries a headline and tag. A `<item_id>#<TICKER>` grade may carry the same pair; the item's own grade sets the card's headline, and a `#TICKER` grade's pair is kept only when the item has none.

### Relations

`relations` names the counterparties the item states, so the owner can give each a source of its own. It is optional: at most 4 entries, each `{"type": "<type>", "name": "<counterparty>", "evidence": <item_id>}`, for example `"relations":[{"type":"acquired","name":"Stemme","evidence":206}]`.

- **type:** what the counterparty is to this grade's ticker: `acquired` (the company acquired, or agreed to acquire, it), `acquirer` (it acquired the company), `customer` (it buys from the company), `partner` (a partnership, MOU, joint venture or teaming), `supplier` (it supplies the company), `subsidiary` (it is the company's subsidiary), `award` (an agency, program or prize body that awarded the company: UNMAS for SPAI).
- Name only counterparties that the item itself states. Never from memory or a sheet (section 9, "Published text").
- Include counterparties that are not the main event: a purchase-order release that also names ARAN Defense lists ARAN Defense.
- **name:** the company's own name, without "Inc." clauses, roles or descriptions: `Stemme`, not "Stemme AG, a German glider maker (the Seller)". Never a covered company, and never the grade's own company.
- **evidence:** the item_id you are grading, as a number. Nothing else.
- **about:** optional: what the counterparty is or does, one plain sentence of at most 160 characters, taken only from this item's own title or excerpt, never from memory: `"about":"Swiss maker of electric motor gliders"`, `"about":"UN agency that runs mine-clearance programs"`. Leave it out when the item does not say. No URL. A bad about (over 160 characters, a URL, a control character) is dropped with a `WARN` line; the relation is kept.
- Investors are not relations: a financing's investors, lenders and underwriters are never listed.
- Relations never change the score, the band or any flag.
- Only the item's own grade (the bare item_id) carries relations; a `<item_id>#<TICKER>` grade sends none.
- The API drops a bad entry (an unknown type, a covered name, a URL or a name over 80 characters, wrong evidence, a repeat, a 5th entry) and prints it as a `WARN` line. The grade is still accepted.

## 11. Calibration anchors

The owner's score wins over old system scores. These anchors are frozen calibration: they test the method on the bases stated (as of 2026-10-01). Score live items on the current sheet base.

| Item | Target | Reason |
|---|---|---|
| EVLV "to Release Q3 Results on Nov 10" (owner 75, grader 10) | 75 | `floor:calendar`, earnings card (R-0060) |
| AGLT "To Host Analyst Investor Day" (grader 10) | 90 | Investor day of a newly public company; owner "arguably #1" |
| ONDS Q2 $83.8M record, guide raised to $525-550M, backlog $757M | 95 | Same-day results with a raise |
| ONDS ">$165M in New Orders" (Zenith 88; owner "more like this") | 93 | p = 30.7 on $537.5M; aggregate, company-reported |
| SSTI "Transom Completes Acquisition" (+25-NSE) | 95 | Buyout close; the 25-NSE is `dup_of` the release |
| ONDS to acquire Aran Defense (owner up) | 84 | `deal`, signed, pending |
| DPRO $10M strategic investment incl. UMAC (grader 58 "vs cash") | 80 DPRO / 76 UMAC | Strategic, covered-to-covered; judged on dilution, not cash |
| RCAT Teal SRR manufacturing-readiness selection | 84 | Core-program selection; "selected", not "award" |
| REKR Oregon DOT intent to award, $1.4M (grader 66) | 76 | p = 2.8 on $50.6M total; no pre-award discount; new state agency +5 |
| AUR-Hirschbach MOU, 500 trucks over two years | 80 | Quantified MOU, named counterparty |
| FMCSA beacon exemption naming Aurora (owner "more like this") | 85 | Final regulator decision |
| MBAI rollout expansion at Mohegan Sun (grader rejected) | 86 | Small-base customer; owner "top feedworthy item" |
| SPAI UNMAS demining contract (grader 55) | 78 | Small-base contract, named counterparty |
| SRFM / MRLN / ASST Q3 results (graders 30 / 35 / 5) | 82 | Own results are never out of scope |
| AXON Santa Fe $2.2M five-year DFR contract (owner up) | 66 | p = 0.06, below the $18.5M tiny line; `group:axon_awards` |
| AXON Riverside sheriff ~$30M body-camera request (owner up) | 72 | `pre_award`, p = 0.8, "requests" |
| RCAT TRICHON VTOL unveiled at AUSA (grader 45) | 62 | Covered flagship product, no order |
| PUSA "Set to Complete Merger, Become Nasdaq-Listed" (owner 50) | 50 | Pre-listing step |
| SATL late operating-profit piece; SERV cut retold 12 days on | 20 | `late_repost` |
| EVLV derivative settlement, April echo | 25 | `stale` legal echo |
| SPAI "to Ring the Nasdaq Opening Bell" | 10 | Ceremony only |
| "Axon Vision receives NIS 6M order"; `strategy` "MicroStrategy Q3 2020 Results" | 3 / 2 | `off_entity`; `stale` + `archive_burst` |
| Synthetic: Army orders $18M of loitering munitions from a covered maker's subsidiary, obligated, base $150M (p = 12.0) | 90 | `floor:unmanned_award`, 10-25 rung; the covered parent takes it |
| Synthetic: Navy exercises a $0.4M option for USV spares, base $400M (p = 0.1) | 65 | `floor:unmanned_award` over the below-tiny band |
| Synthetic: single-award UAS IDIQ, $300M ceiling, nothing obligated, base $600M (p = 50.0) | 85 | `floor:unmanned_award`, `ceiling_only`: the 94 rung, held at the 85 ceiling cap |
| Synthetic: counter-UAS IDIQ, $4M ceiling shared by 4 named awardees, base $1B ($1M each, p = 0.1) | 65 | `floor:unmanned_award`, `multi_award`, `ceiling_only`: ceiling ÷ N, over the below-tiny band |
| Synthetic: a program feed reports that a defense innovation office opened a prize challenge for drone-swarm control software; no company and no amount named, and the row's own ticker sells none | 70 | `floor:new_challenge`, `pre_award`; in scope with no company named |
| Synthetic: the same office opens a $2M solicitation for a document-translation tool, no company named | 60 | `floor:new_challenge`: a small amount never holds it below the floor |
| Synthetic: a second outlet reports the same swarm challenge with no new fact, under another ticker; the opening is graded 70 | null | `duplicate`: once per opening, whatever the source |
| Synthetic: an official notice of a swarm challenge, first seen 30 days after it opened and 20 days before it closes | 70 | `floor:new_challenge`, `late_first_sighting`: the -15 stops at the floor; already closed when first seen, it would get no floor |
| Synthetic: an innovation office names a covered company one of three equal winners of its prize challenge for drone-orchestration software; no amount stated | 65 | `floor:unmanned_award`, `multi_award`, `reason:material`: a win, not the section 7 awards noise |
| Synthetic: a program feed names three outside companies the winners of a prize challenge for drone-orchestration software; no covered company among them, no amount | 65 | `floor:unmanned_award`, `multi_award`: "Outside winners", in scope whatever ticker the row carries |
| Synthetic: a program feed reports that an outside company won a drone order, with no prize challenge behind it and no key account involved | 0-15 | `out_of_scope`: a peer win, as before |
| Synthetic: a program feed carries one release that names the winners of a drone challenge's first round, none of them covered, and opens its second round for entries | 70 | `floor:new_challenge`, `floor:unmanned_award`: the opening's 70 over the win's 65 |
| Synthetic: a program feed reports that a U.S. gauntlet for underwater drones opened for entries; no covered company sells the line, and the row's own ticker's sheet calls it out of scope | 70 | `floor:new_challenge`: the item's own grade; no `#<TICKER>` grade |
| Synthetic: a trade outlet is the first to report that the same gauntlet's trials began today; its opening was graded 70 five weeks ago | 70 | `floor:new_challenge`: the start is the second milestone, never a copy of the opening |
| Synthetic: the organizer's release on the same start arrives a day later with no new fact | null | `duplicate` of the graded start: once per milestone |
| Synthetic: a U.S. gauntlet for underwater drones began on Monday and no report of its start was graded; on Wednesday a trade outlet writes that ten teams put drones in the water on day three | 70 | `floor:new_challenge`: the first report that the event is under way is the start |
| Synthetic: after that grade, a story on day four of the same event | as before | No floor: the start is graded, so this is a later day |
| Synthetic: an industry group's gauntlet for ground robots, run at a U.S. test site, opens for entries | 70 | `floor:new_challenge`: whoever runs it |
| Synthetic: a state's new report of authorized driverless vehicles adds one outside company; the covered company's count is unchanged | 80 | `floor:av_authorization`: an unchanged count is no reason to go lower |
| Synthetic: the covered company's own card of the same report, count unchanged | 80 | `floor:av_authorization`: its own card, never a duplicate of the statewide item |
| Synthetic: the state's next report, two weeks later, with the same title pattern and the same counts | 80 | `floor:av_authorization`: a later report is never a repeat |
| Synthetic: a state's permit list moves an outside robotaxi company from driverless testing to deployment, first seen 30 days after the list's date | 80 | `floor:av_authorization`, `late_first_sighting`: no -15 and no cap of 79 |
| Synthetic: a trade outlet retells that report the next day with no new fact | null | `duplicate` of the graded report |
| Synthetic: a notice says the gauntlet will start next month, or lists its invited entrants, or reports that it has ended | as before | No floor: a save-the-date, a list or a recap is no milestone |
| Synthetic: a signed Department memo sets up an office under Project Agincourt and tells the services to name leads within 30 days; no company named | 90 | `floor:autonomy_order`: the bare grade, and a `#<TICKER>` grade for each other tagged ticker whose sheet has the program lines |
| Synthetic: a Department release says the program's leaders have fixed the date the Autonomous Warfare Command must be running; it names no memo | 90 | `floor:autonomy_order`: a binding milestone in the Department's own release |
| Synthetic: the President signs an order that establishes the Autonomous Warfare Command as a combatant command; no company named | 90 | `floor:autonomy_order`: above the sheets' band for presidential drone actions |
| Synthetic: a Department release says leaders finalized the program's roadmap and lists the milestones it sets | 90 | `floor:autonomy_order`: a release that says the milestones were finalized is an order |
| Synthetic: a Department release presents the leaders' open letter to industry and repeats the start date an earlier memo set | as before | No floor: a letter that only repeats a date sets nothing |
| Synthetic: a named defense outlet is the first to report that such a memo was signed; no release seen | 90 | `floor:autonomy_order`, status `reported`: no -10 |
| Synthetic: that memo itself, first seen 60 days after its date; no copy of it graded | 90 | `floor:autonomy_order`, `late_first_sighting`: no -15, no cap of 79, never `stale` |
| Synthetic: the memo itself arrives after a press story that mentioned it was graded 72 | 90 | `floor:autonomy_order`: a copy graded under the floor never makes the order a duplicate |
| Synthetic: a release on the memo arrives after the memo was graded 90, with no new fact | null | `duplicate`: no new fact |
| Synthetic: the signed memo arrives after a press report of it was graded 90, and adds the offices it tasks and their deadlines | 90 | `floor:autonomy_order`, `reason:new_information`: the document itself, with a new fact |
| Synthetic: a second outlet's story on a memo graded 90 adds the name of one office | as before | No second floor: a press copy, graded on the new fact |
| Synthetic: an official praises the Autonomous Warfare Command at an industry day; the story reports no order | as before | No floor: event coverage, on the sheets' program bands |
| Synthetic: an analyst explains, a month later, what the memo means for drone makers | as before | No floor: a later story that explains an order is not its first report |
| Synthetic: a combatant command sets up its own drone unit with a like name | as before | No floor: not the U.S. Autonomous Warfare Command |

## 12. How to use company sheets

Before scoring, read `companies/<TICKER>.md` for every candidate ticker. Every sheet opens with a required front-matter block:
- **Identity:** `as_of`, `asset_class` (`operating`/`treasury`/`fund`), filer type, `terms`, `aliases`, subsidiaries, predecessors, `match_traps` with case flags, `removed` names.
- **Materiality:** B, `base_basis`, `alt_base` (with `owner:<date>` if set), `fx_as_of`, tiny and lead in USD, `unit_base` where orders come in units (seats, agents, locations or minutes for AI Applications names), shares outstanding, market cap; treasury and fund sheets add holdings and NAV.
- **Holders and customers:** `anchor_holders`; customers and programs with disclosure type (`release`, `call_only`, `filing_only`), revenue share, and `big` (≥5% of revenue).
- **Thesis:** `thesis_drivers` ids; `open_items` with ids and `expires_at` (e.g. REKR notes 2026-12-15, RCAT Steyr acceptance 2026-12-18, AUR 200 trucks by end-Feb 2027); `rank_high` and `noise` line ids; declared custom group keys.
- **Status events:** buyouts, de-SPACs, pending acquisitions and listing status, with dates. News about a pending target counts only after close.

The body adds ladder examples, rank-high and noise lines, and a catalyst calendar (context only). Source-coverage and collector notes belong in `sources/<TICKER>.md` for the worker, not in the grader sheet. The grader sheet keeps only the facts needed to judge freshness and choose the canonical copy.

**Precedence:**
1. **Hard rules** yield only to a sheet line marked `owner:<date>`. They are: entity verification and collisions, freshness and archive gates, status labels and never-conflate, the read-through and investee boundary, dedupe, and the output contract.
2. **Core bands** (4.2.1 table and no intermediate bands, 4.2.2, 4.2.3, the guidance and results rules, 3.01, floors, recap timing) are binding. A sheet value that differs counts only with an `owner:<date>` mark or a documented `thesis_driver` lift. Sheets cite core rules rather than restate them; a restated band with neither mark is ignored.
3. Otherwise **the more specific rule wins**: sheet base, rank-high and noise lines, raised floors, `unit_base`, anchor holders, group keys.
4. **Stale sheet:** `as_of` is more than 100 days old or before the latest print, or a primary item contradicts a status event (SSTI "pending" after close; AGLT "trades as CCXI" after its 25-NSE). Grade on the item, flag `sheet_stale` and `needs_owner`, and keep the sheet base until the owner approves a new one. Confidence ≤0.7 on scores that depend on magnitude.
5. **No sheet or no base:** score on rung, status and scope without magnitude math, null the percentage, flag `no_sheet`, and never invent a denominator. Missing front-matter fields: flag `sheet_incomplete` and skip the dependent outputs.

## Design notes

- Kept design 1's tiny-to-Digest magnitude table (the owner's procurement rule). Merged in design 2's status columns, dilution table, treasury yardsticks, form-by-form SEC grid, archive-burst definition and `owner:`-marked precedence.
- The owner wins every conflict:
  - Pre-award is never discounted.
  - Date notices are fixed at 75, the owner's EVLV grade.
  - Quantified MOUs score 60-85.
  - Small-base customers floor at 70.
  - The lead line covers company-reported orders.
  - Capital is judged by dilution.
  - Own results are never out of scope.
- v3.5 adds the AI Applications names without changing a Physical AI band: the collision rows, the software results line, the units and large-cap lists and the section 7 AI Applications lines apply to the ten new names, the new authorization identifiers only add to the `permission` row, and the `covered_pair` limits keep a Physical AI side's floor to pairs among the 24 Physical AI names (a deal with Palantir or another AI Applications company is graded on the Physical AI sheet as before) while an AI Applications side takes the floor only at or above its tiny line, or with no value below a $1B base.
- v3.1 sets one meaning per identifier across all 26 names:
  - Base basis list and USD tests.
  - Unit yardstick.
  - Deal magnitude lift.
  - No bands between tiny and lead.
  - Guidance and 2.02 floors of 80.
  - One 3.01 lift.
  - Treasury bands decided once, plus a BOT NAV yardstick.
  - Venue tier and the integration tier.
  - Anchor-holder class, investee rule and collision table.
  - Required sheet front matter.
  - Anchors frozen on their stated bases.
- The "new agency" lead override is limited to federal, military and foreign national buyers, so state wins stay Digest (REKR 76).
- Dropped:
  - Tier 2/3 read-through precedents, adjacent comparables, industry playbooks and discovery lanes (Defense Tech Watch, robotaxi, AI-cloud, humanoids).
  - The sovereign-budget override.
  - Edition, Top-10, slot and trial-panel mechanics, and capacity-dependent fill.
  - Ops and collector notes (now in `sources/<TICKER>.md`).
  - Legacy profiles with `[ADD]` placeholders, and duplicate or retired precedents.
  - Edition-only reason codes, lane-pack suppress lists for covered makers, and Zenith's "results-date notice is left out".
