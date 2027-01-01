---
ticker: UMAC
name: Unusual Machines, Inc.
as_of: 2026-11-18
revision: "2026-12-07 rev5: Blue UAS list changes (owner:2026-12-07) added: UMAC part removals or returns on DCMA's full list 80-90; list-wide changes, list rules and list outages (page errors, corrected reports) 70-79 under US drone rules, never below a band that already applies; raise-only, no other facts changed. 2026-11-24 rev4: Defense budget block (owner:2026-11-24, Phase 1a.2) replaces the appropriations and CR block; NDAA and topline moves count. 2026-11-24 rev3: Driver lines (owner:2026-11-24) added; no other facts changed. 2026-11-18 rev2: brought in line with core v3.0. Sheet-local band restatements removed, front matter added, collector notes moved to sources/UMAC.md. No new facts were added. A web re-check was not possible in this pass because the search budget was used up, so the facts stand as researched on 2026-11-18."
asset_class: operating
filer_type: domestic (10-K / 10-Q / 8-K); CIK 0001956955; FY ends Dec 31
listing: NYSE American (UMAC)
fx_as_of: 2026-11-18   # all sheet figures are USD; no conversion needed
base_usd: 63_700_000
base_basis: "FY2026 implied: 9M 2026 actual $38.72M (10-Q) + $25M Q4 target (2026-11-05 call). Sheet base wins under core §12.2."
alt_base: {flag: true, usd: 55_600_000, basis: "Q3 2026 $13.9M x 4 (the core default, because the Q4 target is not formal guidance)"}
tiny_usd: 637_000      # 1% of base (base < $100M)
lead_usd: 6_370_000    # 10% of base
shares_basic: 51_910_000   # 10-Q cover, 2026-11-05 (49.98M at 2026-09-30)
market_cap_usd: 550_000_000  # ~$10.59 on 2026-11-17 (MarketBeat)
cash_usd: 162_000_000        # 2026-09-30, no borrowings
terms: ["Unusual Machines", "Fat Shark", "Rotor Riot", "Rotor Lab", "Upgrade Energy", "DroneNX"]
aliases:
  - {term: "UMAC", case: exact, needs: "company name, exchange-qualified ticker, or drone context"}
  - {term: "Upgrade Energy", case: insensitive, needs: "battery, drone or UMAC context"}
  - {term: "Rotor Lab", case: insensitive, needs: "motor, drone or UMAC context"}
  - {term: "Brave", case: exact, needs: "Rotor Riot flight-controller or ESC context"}
match_traps:
  - {term: "UMAC", case: exact, trap: "cryptographic message authentication code"}
  - {term: "Brave / BRAVE1", case: insensitive, trap: "Ukraine BRAVE1 defense cluster; Brave browser"}
  - {term: "Aura", case: insensitive, trap: "unrelated brands"}
  - {term: "fat shark", case: lower, trap: "the animal"}
  - {term: "Owl", case: insensitive, trap: "the word; the counterparty is Owl Autonomous Imaging"}
  - {term: "Drone Nerds", case: insensitive, trap: "XTI Aerospace unit, not UMAC"}
  - {term: "Fat Shark / Rotor Riot as 'Red Cat brands'", case: insensitive, trap: "pre-2024-02 stories; ownership has since moved"}
  - {term: "Black Widow / FANG", case: insensitive, trap: "Red Cat (RCAT) products; UMAC only if UMAC parts are named"}
  - {term: "PUSA", case: exact, trap: "items before Powerus took the ticker (Aureus Greenway)"}
cross_sheet_checks: [RCAT, PUSA, DPRO]   # check against the core §1 collision table before scoring
removed: []
thesis_drivers:
  - q4_target            # $25M Q4 2026 revenue target
  - ddp_flow             # Drone Dominance Program demand via OEM customers
  - oem_orders           # named OEM purchase orders
  - investee_portfolio   # strategic stakes and marks (Powerus, XTEND, Draganfly, Owl)
  - capacity_margin      # motor line, battery ops, 40% GM target, adj. EBITDA+ 2027
  - domestic_cameras     # domestic camera production, early 2027
  - dilution_overhang    # CEO warrant, resale S-3, earnouts, ATM
  - policy_tailwinds     # own items, plus read-through items under "Driver lines" (owner:2026-11-24): FCC Covered List, FAA drone rules incl. Part 108
  - presidential_drone_actions   # read-through only, "Driver lines" (owner:2026-11-24)
  - dow_industrial_policy        # read-through only, "Driver lines" (owner:2026-11-24)
  - dow_program_pathways         # read-through only, "Driver lines" (owner:2026-12-15)
open_items:
  - {id: q4_target_25m, text: "Q4 2026 revenue vs $25M target (call, 2026-11-05)", expires_at: 2027-03-31}
  - {id: fy2027_outlook, text: "First 2027 revenue target or guidance", expires_at: 2027-03-31}
  - {id: upgrade_earnout_p1, text: "Upgrade Energy earnout, first 12-month period from 2026-05-07 (up to $26M cash total)", expires_at: 2027-06-30}
group_keys: [earnings_calendar]
owner_marks:
  - {line: "Driver lines", mark: "owner:2026-11-24", overrides: "core 1 out-of-scope rule for policy and budgets, the core 9 read-through boundary and, for topline defense budget moves only, its sector-budgets exclusion, the core 4.5 timeliness deduction below 70 for Digest items, and the core 4.1 reported deduction and prospective cap for the credible-report bands only, for US drone rules, presidential drone and airspace actions, the defense budget (appropriations, NDAA, reconciliation and CRs, including topline moves), and DoW drone industrial policy only"}
  - {line: "Blue UAS list changes", mark: "owner:2026-12-07", overrides: "core 1 out-of-scope rule, the core 9 read-through boundary and the core 4.5 timeliness deduction below 70 for Digest items, for DCMA Blue UAS Framework List and Cleared List changes and Blue list rules that reach drone parts, graded as stated under Score ranges (Digest) and Driver lines, US drone rules"}
  - {line: "Driver lines", mark: "owner:2026-12-15", overrides: "core 1 out-of-scope rule for policy and budgets, the core 9 read-through boundary, the core 4.5 timeliness deduction below 70 for Digest items, and the core 4.1 reported deduction and prospective cap for the credible-report band only, for DoW drone program pathways (Drone Dominance product lines and pathways, Project Agincourt, AUTOWARCOM and DAWG, Replicator, and counter-UAS program funding) only"}
---

# UMAC — Unusual Machines, Inc.
_Researched 2026-11-18. NYSE American: UMAC (8-K and S-3 cover pages). CIK 0001956955. Fiscal year ends Dec 31. Nevada corporation; HQ 5728 Major Blvd, Suite 250, Orlando, FL. CEO Dr. Allan Evans (services via 8 Consulting LLC), CFO Brian Hoff, President Andrew Camden, CRO Stacy Wright. The Q4/FY2026 date has not been announced. Last year's Q4 letter came out 2026-03-09 (8-K 2.02) and the 10-K on 2026-03-12, so expect early to mid March 2027. Bands, floors and dilution tables come from core v3.0. This sheet gives UMAC's inputs (base, thresholds, drivers, open items) and the worked examples. Sheet-local values are marked "thesis lift" with their driver id._

## Identity & matching
- Legal entity: **Unusual Machines, Inc.** Subsidiaries and brands that count as UMAC news on their own:
  - **Fat Shark**: FPV headsets, cameras and VTX.
  - **Rotor Riot**: FPV store, plus the Brave-branded flight controllers and ESCs.
  - **Rotor Lab Pty Ltd**: Australian motor designer, acquisition closed 2025-09-03.
  - **Upgrade Energy LLC**: the acquired business was DroneNX LLC d/b/a Upgrade Energy, a battery maker. The acquisition **closed 2026-10-19** ([8-K](https://www.sec.gov/Archives/edgar/data/1956955/000168316826008046/umac_8k.htm), filed 2026-10-23). Its CEO is Matthew Barnard.
- Aliases need context (front matter `aliases`):
  - "UMAC" alone also means the cryptographic MAC. Require the company name, the ticker with an exchange, or drone context.
  - "Upgrade Energy" and "Rotor Lab" need battery, motor or drone context.
- Reject these collisions as `reason:off_entity`, scored 0-5 (front matter `match_traps`):
  - Bare "Brave": the BRAVE1 Ukraine cluster or the browser.
  - Bare "Aura", or "fat shark" the animal.
  - "Owl" the word. UMAC's counterparty is Owl Autonomous Imaging.
  - "Drone Nerds": a unit of XTI Aerospace, not of UMAC.
  - Red Cat's Black Widow or FANG news, unless it names UMAC parts.
  - Pre-2024-02 stories that call Fat Shark or Rotor Riot "Red Cat brands".
  - PUSA items dated before Powerus took the ticker, when it belonged to Aureus Greenway.
- **Cross-sheet collisions:** RCAT, PUSA and DPRO are covered and appear in UMAC items. An item naming both companies is direct involvement for both: one object per ticker with `also:<TICKER>` and `floor:covered_pair` where it applies. Before scoring, check the item against the core §1 collision table.
- Donald Trump Jr. or Dominari pieces with no new UMAC fact are commentary: `reason:out_of_scope`, below 20.

## What the stock trades on
1. **Hitting quarterly revenue targets** (`q4_target`, open item `q4_target_25m`). Q3 was $13.9M (+551% y/y), at the top of the $12–14M internal target. The **$25M Q4 target** was reiterated on the 2026-11-05 call ([Q3 letter](https://www.sec.gov/Archives/edgar/data/1956955/000168316826008346/umac_ex9901.htm); [finviz](https://finviz.com/news/418087/unusual-machines-misses-on-gaap-investment-markdowns-but-revenue-beat-and-reaffirmed-25m-q4-target-shift-the-debate-to-execution)). The $25M figure is not in the letter itself.
2. **Drone Dominance (DDP) flow-through and named OEM orders** (`ddp_flow`, `oem_orders`). Examples are Powerus $16.9M and PDW $3.75M. DDP Phase III / Gauntlet III ($450M, about 60k one-way attack drones; testing about March 2027) feeds 2027 demand ([DroneLife](https://dronelife.com/2026/10/14/drone-dominance-phase-iii-gauntlet-2-5/)).
3. **Working capital and the investee portfolio** (`investee_portfolio`). UMAC holds $162.0M cash and $98.4M of short-term investments ($53.4M at fair value plus $45.0M at cost), including Powerus and XTEND. The investments drove an **$18.4M unrealized loss in Q3**, and the inventory build ($42.4M to $65.9M) is the bears' main point.
4. **Capacity and margin** (`capacity_margin`, `domestic_cameras`). Gross margin was 35.4% against a 40% target. A new automated motor line will add 100k motors a month once fully operational, 100k sq ft of space is being added in Q4, and domestic camera production starts early 2027. Management targets positive adjusted EBITDA in 2027 (Q3 adjusted EBITDA was -$0.7M).
5. **Policy tailwinds** (`policy_tailwinds`). The FCC Covered List now covers foreign drones and components, the NDAA sourcing rules apply, and the FAA Part 108 final rule is pending at OIRA. On UMAC's own items it is a thesis lift. Policy news that does not name UMAC counts only under "Driver lines" below (owner:2026-11-24): US drone rules, presidential drone actions, appropriations, NDAA, reconciliation and CR actions that name a drone program or move the defense topline, and DoW drone industrial policy. Other policy news is out of scope (core §9).
6. **Dilution and overhang** (`dilution_overhang`). The CEO warrant (5M at $25, about 9.6% of 51.91M shares, approved 2026-10-05), the S-3 resale of 1.93M shares (filed 2026-11-13), and earnouts.

## Materiality bases
- **Revenue base B: $63.7M.** This is FY2026 as implied by actual 9M revenue of $38.72M ([10-Q](https://www.sec.gov/Archives/edgar/data/1956955/000168316826008349/umac_i10q-093026.htm)) plus the $25M Q4 target. The core default would be Q3 × 4 = $55.6M (`alt_base`), but the sheet base governs. Roll it to the FY2027 target or guidance once one is given, with owner approval (core §12.3). For reference, the Q4 target annualizes to $100M.
- **Thresholds** (core §4.2.1; p = V ÷ $63.7M on total order value):
  - **Tiny: below $0.637M** (p < 1). Scores 25-39, or 55-65 for a first customer, new country or first production-scale buy.
  - **p 1-3 ($0.64–1.9M):** binding 72-80.
  - **p 3-10 ($1.9–6.37M):** binding 80-89.
  - **Lead: $6.37M or more** (p ≥ 10). Binding 90-97, `floor:lead_order`.
  - Selected or pre-award rows and quantified MOU rows follow the core table. The small-base rule does not apply, because B is above $25M.
- **Backlog:** none disclosed. Treat company-announced POs as booked orders (`company_reported`).
- **Liquidity:** $162.0M cash at 2026-09-30, no borrowings, working capital $342.1M. Shares outstanding were 49.98M at 9/30 and 51.91M at 2026-11-05 (10-Q cover).
- **Market cap:** about $550M at $10.59 on 2026-11-17 ([MarketBeat](https://www.marketbeat.com/instant-alerts/consensus-unusual-machines-inc-umac-what-are-researchers-saying-about-this-stock-2026-11-17/)).
- **Capital events (core §4.2.2, d ÷ 51.91M basic shares):**
  - d of 5% is about 2.6M shares, 10% about 5.2M and 20% about 10.4M. Grade by the core dilution table.
  - A $60M ATM program is in place (10-Q). That is about 5.7M shares at $10.59, or 10.9% of shares and of market cap. Grade takedowns by d.
- **Outbound strategic investments (thesis lift, `investee_portfolio`).** Core has no rung for minority stakes UMAC makes. Grade them on the `deal` rung:
  - A stake of 10% of B ($6.37M) or more: 75-85.
  - $1M up to $6.37M: 55-70.
  - Covered-to-covered stakes take `floor:covered_pair` (75).
- **Investment marks (thesis lift, `investee_portfolio`):** a disclosed mark or write-down of $10M or more (about 10% of the $98.4M portfolio) scores 70-80 as a standalone disclosure. Inside a results item it is a fact for `why`.

## Event ladder for this name
Score ranges below apply core v3.0 to UMAC's base. Historical examples are older than 21 days and now grade `stale`. They are kept only to show the band.
- **Lead (90-100)**
  - An order or PO of $6.37M or more (p ≥ 10), `floor:lead_order`. Examples:
    - "Unusual Machines Receives $16.9 Million Purchase Order from Powerus for American-Made Drone Components", 2026-10-22 ([EX-99.1](https://www.sec.gov/Archives/edgar/data/1956955/000168316826008013/umac_ex9901.htm)). p = 26.5; it covers motors, batteries, cameras and VTX. Score about 93 with `also:PUSA` and `floor:covered_pair`.
    - Historical: Strategic Logix $12.8M order, 2025-09-30 ([EX-99.1](https://www.sec.gov/Archives/edgar/data/1956955/000168316825007320/umac_ex9901.htm)). p = 20.1.
  - Equity raises graded by the core dilution table: d ≥ 20% scores 85-95. Missing share counts: use proceeds ÷ market cap, confidence ≤ 0.6. Example: the $150M public offering, 424B5s dated 2026-03-19 and 2026-03-20.
  - The Q4 print against the $25M target (`floor:results` 80; `resolves:q4_target_25m` gives `floor:open_item` 80).
    - A ≥20% miss (revenue of $20M or less) is Lead by core.
    - Thesis lift (`q4_target`): a miss or beat of 10% or more (≤ $22.5M or ≥ $27.5M) adds +5-15.
    - Withdrawal of the target, or a first 2027 target or guidance (`resolves:fy2027_outlook`), follows the core guidance rule.
  - The largest customer named as a new 10% customer (`results` rung, 80-98). A loss at a key customer takes `floor:key_loss` 70 and is mirrored at the size of the original win.
- **Digest (70-89)**
  - Same-day quarterly results with figures (`floor:results` 80). Example: Q3 2026 letter, 2026-11-05: $13.9M revenue, 35.4% gross margin, $162.0M cash, Q4 target reiterated on the call. Revenue landed at the top of the target, so score about 84.
  - Orders of $1.9–6.37M (p 3-10): 80-89. Examples:
    - PDW $3.75M, 2025-12-22 ([EX-99.1](https://www.sec.gov/Archives/edgar/data/1956955/000168316825009300/umac_ex9901.htm)). p = 5.9.
    - The Powerus order of more than $5M, 2026-04. p ≥ 7.8, with `also:PUSA`.
    - $2.1M PO from an unnamed customer, 2026-01-15 ([EX-99.1](https://www.sec.gov/Archives/edgar/data/1956955/000168316826000348/umac_ex9901.htm)). p = 3.3, so 80-89, about 80. `floor:order` does not apply because the counterparty is not named. Write "unnamed customer" in `why`.
  - Orders of $0.64–1.9M (p 1-3): 72-80. A binding order with a named counterparty and no value: 70-78 (`floor:order`) unless it is clearly minor.
  - Acquisition as acquirer (`deal`): signed 75-88, closed 75-85. Example: Upgrade Energy closing, 2026-10-19: 1,792,012 shares (about $25.0M; d = 3.6% of 49.98M) plus $1M cash, with a cash earnout of up to $26M. Score about 82, with a thesis lift from `capacity_margin` (batteries).
  - Strategic stakes (outbound rule in Materiality bases). Examples:
    - "Invests an Additional $20 Million in XTEND AI Robotics", 2026-09-09 (total $27.5M). 75-85.
    - The $5M Draganfly stake at $5.35/share, 2026-09-28 ([BNN](https://www.bnnbloomberg.ca/business/technology/2026/09/28/trump-jr-backed-unusual-machines-us-asset-manager-invest-us10m-in-canadas-draganfly-reuters-exclusive/)). Core anchor: 76 for UMAC and 80 for DPRO, `floor:covered_pair`.
  - ATM takedowns, graded by d.
  - CEO or CFO in or out: `floor:neo_ceo_cfo` 75. COO, President or CTO: `people` 70-88. Other named executive officers: `floor:neo` 70.
  - Blue UAS listings of new parts (`permission`): 70-90.
  - Blue UAS list removals and returns (owner:2026-12-07, `permission`, `policy_tailwinds`): a UMAC part (Fat Shark, Rotor Riot or Brave, or any part listed under Unusual Machines) taken off, or put back on, DCMA's Blue UAS Framework List or Cleared List: 80-90. This is an Event ladder line, not a Driver line, so the Driver-lines cap of 89 does not apply. A removal ranks like a win (core 4.4: a miss is bad news, not noise). It counts when the item names the part or the maker anywhere in its text, not only in the title. When the title or excerpt reports a Blue UAS list change but not which makers lost or gained parts, open the source once before scoring under 70. A removal counts only when the part is gone from DCMA's full list. A portal page that shows part of the list, a list-diff summary marked "unconfirmed" (many entries changed in one check), or a report later corrected is not a removal: grade it as a list outage under Driver lines, US drone rules, "Blue UAS lists" (70-79), even when it names a UMAC part. Owner, 2026-12-07: "US restrictions or removal thereof are highly important to UMAC." Worked example: FlightBrief, 2026-12-06, first titled "The Pentagon's approved drone parts list shrank by three-quarters in a day", reported that 168 of 227 parts, Unusual Machines' five among them, had left the Framework List on 2026-12-05. FlightBrief corrected it on 2026-12-07 ("The Pentagon's drone parts list never lost 168 parts: a DCMA page hid them"): one DCMA portal page showed 59 entries from 2026-12-05 to 2026-12-07, while the full list kept all 228, UMAC's five parts included. Not a removal: a list outage, about 70, final 70, tag `News`. `why` says a DCMA page showed part of the list and no part left it; it names Unusual Machines only when the graded copy does (the corrected body does not).
  - New production lines with stated capacity (`proof`): 60-85, plus a `capacity_margin` lift.
  - Earnings-date notices: fixed 75, `floor:calendar`, `group:earnings_calendar`.
- **Borderline (40-69)**
  - Auditor change: Salberg & Company to Ernst & Young with no disagreements, 8-K 4.01, 2026-08-12 ([8-K](https://www.sec.gov/Archives/edgar/data/1956955/000168316826006280/umac_8k.htm)). Routine change, 40-55, about 50.
  - CEO warrant:
    - Adoption, "Adopts Performance-Based Executive Compensation" (8-K 5.02, 2026-07-28). A pay plan scores below 25 by core, plus a `dilution_overhang` lift for 5M warrants (9.6%). About 40.
    - Approval on 2026-10-05 by 9.21M votes for and 7.63M against ([5.07](https://www.sec.gov/Archives/edgar/data/1956955/000168316826007699/umac_8k.htm)): 45-65, about 50. Evans waives cash pay after 2026-12-31.
  - S-3 resale shelf, 2026-11-13, with no primary offering: 1,929,272 shares, 3.7% of outstanding. 40-55, about 45.
  - Facility leases: "Expands Orlando Manufacturing Footprint to Support Battery Operations", 2026-06-25 (8-K 1.01). 50-60; with stated capacity it grades as `proof`.
  - Named-counterparty partnerships with concrete integration but no volume (core scope rule): 55-65. Example: Altana supply-chain partnership, 2026-09-03, about 58. A generic partnership scores 25-39.
  - Outbound investments under $6.37M. Example: Owl Autonomous Imaging $5M secured convertible note (7%, due 2027-07-31), dated 2026-07-31. About 60.
  - Orders below tiny ($0.637M): 25-39, or 55-65 for a first customer, new country or first production-scale buy.
- **Reject (<40)**
  - VP promotions: Trish Ellis 2026-06-01, Tyler Crane 2026-07-13. Below 25.
  - "Added to Russell 2000", 2026-06-29. Index inclusion, 30-39.
  - Conference participation: 2026-07-31 and 2026-09-08. 0-20, `reason:promotional`.
  - Annual-meeting record date, 2026-07-28. 10-20.
  - Investor-deck 8-K 7.01 with no new figures, 2026-11-10. Repeat deck, 20-35.
  - Officer pay changes (8-K 5.02(e), 2026-04-07). Below 25.
  - Rotor Riot hobby content (`reason:promotional`). Stock-move and price-target pieces: below 20, `reason:out_of_scope`.

## Always surface (floors)
Core floors apply as written: `results` 80, `guidance` 80, `open_item` 80, `lead_order` 90, `order` 70, `covered_pair` 75, `deal_signed` 75, `neo_ceo_cfo` 75, `neo` 70, `capital_big` 75, `calendar` 75, `deficiency` 70, `key_loss` 70, `existence` 85. Grade 8-K Items 1.01, 2.01 and 3.02, 424B5s, S-3s, 4.01s, Form 4s and Form 144s by the core §5 grid. UMAC adds no per-form floors.

UMAC thresholds behind the core floors:
- `lead_order`: V ≥ $6.37M.
- `order`: V ≥ $0.637M with a named counterparty.
- `capital_big`: d ≥ 10%, about 5.2M shares, or a discount of 15% or more.

UMAC-specific surfacing (thesis lifts, not new floors):
- Any PO naming Powerus, Red Cat/Teal, PDW, XTEND, Draganfly or a DDP vendor is a `floor:order` candidate even without a value (core no-value rule, 70-78). Add `ddp_flow` or `oem_orders` to `thesis_drivers_hit`.
- Upgrade Energy earnout or battery-revenue disclosures: `capacity_margin`. The first-period result takes `resolves:upgrade_earnout_p1`.
- Investment marks or write-downs of $10M or more: `investee_portfolio`, 70-80 standalone.
- Any disclosure of largest-customer share: `results` rung when it reveals a new 10% customer.

## Noise patterns
- **Archive bursts (core §8, R-0050)**, all notified=1 in news-monitor-db:
  - On 2026-10-28 at 14:50, `unusual_press` delivered 15 items in one crawl, dated 2026-06-01 to 2026-10-22.
  - On 2026-07-29 at 15:33, the `unusual` key delivered 40 8-Ks dated 2025-06-30 to 2026-07-28.
  - Gate each item on its own event date. Anything more than 21 days old scores 0-9 with `reason:stale`, `archive_burst` and `source_repair`.
- **Late press copies.** The 10-28 burst delivered the Powerus PO 6 days late and the Upgrade close 9 days late. `unusual` had already carried the same-day 8-Ks (2026-10-22 and 2026-10-23). When the 8-K was graded first, the release is the same event: `score: null`, `reason:duplicate`, `dup_of:<8-K item id>`. Grade it as an update only if it adds facts.
- **Bare EDGAR titles.** Every `unusual` item is titled "Unusual Machines, Inc.: 8-K filed <date>". Open the filing (`read_source: true`) and grade by the Item numbers and the exhibit text (core §5). A 7.01 deck or conference copy scores below 40.
- **Promotional and HR items.** Conferences and record dates score 0-20 with `reason:promotional`. VP promotions score below 25. Russell inclusion scores 30-39 with `reason:below_materiality`.
- **Same-day duplicates.** The 8-K exhibit and the press release are the same release (for example the Q3 letter on 2026-11-05 in both keys). If both arrive in one run, the release is canonical. An earlier 8-K stays canonical until the release arrives (core §5). The other copy is a duplicate with no independent score.
- **Recaps.** Secondary earnings recaps more than 24h after the print, and target retellings more than 72h after, score below 30 with `reason:late_repost` (core §7).

## Catalyst calendar
- **Q4 2026:** 100k sq ft expansion and the ramp of the automated motor line (`capacity_margin`).
- **S-3 effectiveness (filed 2026-11-13, timing open):** frees 1,929,272 shares for resale. That is Barnard's 1,792,012 Upgrade shares plus 137,260 Rotor Lab shares. The EFFECT notice itself scores 0-15.
- **Late 2026 to early 2027:** the FAA Part 108 final rule. It went to OIRA on 2026-07-10, and the FAA said in September it hopes to publish before year-end ([UAV Coach](https://uavcoach.com/part-108-stuck/), 2026-09-16). The final rule, and a credible report of a new step on it (cleared by OIRA, a publication date set), are graded under "Driver lines" below (US drone rules, owner:2026-11-24). Status pieces that only repeat the known OIRA review, and explainers, are under 40 or `duplicate` (Driver lines, Copies).
- **2026-12-31:** the CEO services agreement with 8 Consulting runs to this date. Evans's cash compensation ends after it under the warrant deal.
- **Early 2027:** domestic camera production begins (`domestic_cameras`; a start or a slip is `proof`).
- **About March 2027:** DDP Gauntlet III testing, followed by orders. Context only unless an item names UMAC or a UMAC order.
- **About March 2027 (open items `q4_target_25m`, `fy2027_outlook`, expire 2027-03-31):** Q4/FY2026 results. This tests the $25M Q4 target and should bring the first 2027 outlook.
- **About May 2027 (open item `upgrade_earnout_p1`, expires 2027-06-30):** the first 12-month calculation period of the Upgrade earnout ends. The S-3 says the earnout covers two 12-month periods measured from the 2026-05-07 merger agreement, with up to $26M in cash.
- **About September 2027:** the final Rotor Lab earnout tranche (the second anniversary of the 2025-09-03 closing). The first tranche, for the 12 months to 2026-09-02, was settled after Q3 with 137,260 shares.
- **2027:** the adjusted-EBITDA-positive target. The CEO warrant tranches (1M each) vest at $25, $40, $60, $80 and $100 on a 20-trading-day average; the warrants expire 2031-07-24.

## Customers, programs, agencies & counterparties
| Counterparty | Disclosure | Relationship | big (≥5% rev) |
|---|---|---|---|
| **Powerus (PUSA, covered)** | `release` | A PO of more than $5M (2026-04) and the $16.9M PO (2026-10-22). UMAC also made a $30M equity investment, disclosed in June 2026. Customer and investee; covered pair | yes |
| **Red Cat / Teal Drones (RCAT, covered)** | `filing_only` | Related party: Red Cat's CEO Jeffrey Thompson sits on UMAC's board (re-elected 2026-10-05). Related-party revenue was $2.0M in Q3 and $4.2M over 9M 2026 (about 11%), with $1.9M of related-party receivables | yes |
| **Performance Drone Works** | `release` | A $3.75M initial order (2025-12-22) under a strategic supplier relationship | unknown |
| **XTEND** | `release` | Customer and investee ($27.5M total), and a DDP Gauntlet II close-quarters leader | unknown |
| **Strategic Logix** | `release` | A $12.8M order for RRSL drone systems (2025-09-30) | unknown (2025) |
| **Draganfly (DPRO, covered)** | `release` (counterparty, Reuters) | A $5M stake at $5.35/share (2026-09-28); covered pair | n/a (investee) |
| **Owl Autonomous Imaging** | `release` | A $5M secured convertible note (2026-07-31) | n/a (investee) |
| **XTI Aerospace / Drone Nerds** | counterparty releases | Grade only when the release names UMAC | n/a |
| **Drone Dominance Program** (Department of War / DIU) | official records | UMAC supplies components to DDP vendors; it is not a DDP vendor itself | program |

**XTEND news (owner:2026-12-07).** The owner, 2026-12-07: "XTEND is an important competitor to Red Cat as well and a major and growing player in the drone space. I would like news from them ranked more material." XTEND is a UMAC investee ($27.5M total stake) and customer, so its own news counts for UMAC even when it does not name Unusual Machines. Its releases (`xtend`, `xtend_jfb`) arrive as COUNTERPARTY items; third-party articles about XTEND count the same way.
- **XTEND contracts, orders, program selections, financings and new products:** 65-80. They move the value of UMAC's stake and the demand for UMAC parts. Use the upper part for a large order or a US program selection. `investee_portfolio`, plus `ddp_flow` or `oem_orders` for orders and program selections. The band includes the thesis lift: add none on top.
- **Other XTEND corporate news, only these** (results, guidance, CEO or CFO changes, partnerships and MOUs): 50-64, `investee_portfolio`; results with figures at the upper part.
- **Higher lines win:** an XTEND item that another line of this sheet scores higher (it names UMAC parts, a UMAC order or UMAC's stake, a rival replacing UMAC at XTEND, Driver lines) keeps that higher score: the order bands by p or `floor:order` 70-78, Strategic stakes 75-85, investment marks of $10M or more 70-80, `money` 70+. This line only raises.
- **Overrides:** for these items only (core 12.1): the core 9 read-through boundary and its investee rule, the "DDP awards to UMAC customers" line below, and the on-entity test for counterparty releases under Source coverage gaps, for XTEND only. Core 4.5 timeliness, core 8 duplicates and freshness, and the entity checks apply as usual. Core 7 noise applies as usual: awards and lists, conference, investor-conference and trade-show appearances or showcases that launch no product, booth notices, webinars, blogs and letters, hiring posts, stock-move pieces, price targets and ratings keep their core 7 scores. A patent with no product is Borderline 40-54. R-0034 does not apply to XTEND products under this line.
- **Published text:** facts only (core 9). Never write Unusual Machines, UMAC, Fat Shark or Rotor Riot unless the item names them.
- **Red Cat too:** XTEND is also a Red Cat rival. Every XTEND item graded here also takes a `"<item_id>#RCAT"` grade by the XTEND line in RCAT.md (owner:2026-12-07), even when `affects` lists UMAC only (items stored before 2026-12-07). Read that line only: `grep -A8 "XTEND (NYSE: XTND) news" .zenith/rubric/RCAT.md`.
- **Worked example:** "XTEND Launches XOS Command, Bringing AI, Robotics and Sensors Together at the Tactical Edge" (2026-12-03): a new XTEND product that names no UMAC part, about 66 for UMAC. It was graded 8 (`out_of_scope`) before this line.

## Competitors & read-through
Core §9 applies. Peer news is `out_of_scope` (0-15) unless it passes one of these tests:
- **Rival at a key account (§9.4).** ModalAI, ARK Electronics (flight controllers and ESCs) or Orqa (FPV) named as a supplier to Powerus, Red Cat/Teal, PDW or XTEND for a category UMAC sells: 50-69 as a possible loss. If replacement of UMAC is confirmed, it is `money` bad news (70+). A rival's Blue UAS listing or general contract win alone is out of scope.
- **DDP awards to UMAC customers** (Powerus, XTEND, PDW, Teal) are not UMAC items unless the item names UMAC parts or a UMAC order.
- **Investee share-price moves** change UMAC's GAAP result but are not UMAC items unless UMAC discloses a mark.
- **US government drone actions** (drone rules, presidential drone and airspace actions, appropriations, NDAA, reconciliation and CR actions that name a drone program or move the defense topline, DoW drone industrial policy such as a DoW loan, equity stake or production partnership): graded under "Driver lines" below (owner:2026-11-24), even when the item names no covered company.
- **Published text** names UMAC only when the source does. Internal mappings move scores, never `why` or `note_hook`.

## Driver lines (owner:2026-11-24)
On 2026-11-24 the owner approved these lines (Round 7 Phase 1a, the drone group). They let four kinds of US government drone news count for UMAC when the item does not name Unusual Machines. UMAC sells motors, batteries, cameras, VTX, flight controllers and ESCs to US drone builders (Powerus, Red Cat/Teal, PDW, XTEND), so US rules, orders, budgets and DoW production policy for drones decide who builds drones in the US and with whose parts. The pattern is GRRR.md "Policy read-through" (owner:2026-11-24), cited as the precedent and not repeated here. The Defense budget block also counts topline defense budget moves that name no drone program (owner, 2026-11-24: "Toplines should be in the digest").

Shared rules for the four blocks:
- **Overrides:** for items a block covers, and only those (core 12.1): the core 1 out-of-scope rule for policy and budgets, the core 9 read-through boundary, the core 4.5 deduction below 70, and, for the credible-report bands only, the core 4.1 `reported` deduction and `prospective` cap: those items score the band (70), keep status `reported`, and `why` says "in talks" or "draft". Everything else in core applies: entity checks and traps, core 8 freshness and dedupe, and the output contract. For the Defense budget block only, the core 9 "sector budgets" exclusion is lifted too, for topline defense budget moves.
- **Timeliness (core 4.5):** apply 4.5 as usual, but it never takes an item scored in a Digest band of these lines (70-89) below 70: score 70, not 65. This is sheet text, not a core floor: flag no `floor:` id. Over 21 days at first sighting, core 8 applies unchanged (`stale`, or `late_first_sighting` for an official record). Bands below 70 take the full deduction. Worked-example scores are final scores, after 4.5 or core 8.
- **Thesis lift (core 4.4):** the bands below already include it. List the block's `id` in `thesis_drivers_hit`, but add no +5-15 and no rung on top. Core 4.3 novelty does not stack on these bands either. A Driver-lines item never scores above its block's band, and never above 89.
- **Copies:** the official record (Federal Register, White House, enacted text, committee release, DoW release) is canonical over news of the same action (core 8). Explainers, op-eds, law-firm alerts and re-reports are `duplicate` of the first graded copy, or under 40 when nothing was graded before. This covers copies of an official record, of an item already graded, or of a known status (a rule that has been at OIRA for months). A news report of a new pending step (talks, a draft rule or order, an expected CR) is not a re-report: the first copy graded takes the credible-report band, even when it cites another outlet ("per WSJ", ": WSJ", "reportedly"), and later copies are `duplicate` of it. A copy that adds a fact (an effective date, a named program, a dollar figure) is an update on that fact.
- **Published text:** facts only (core 9). Never write Unusual Machines, UMAC, Fat Shark, Rotor Riot, Rotor Lab or Upgrade Energy unless the item names them. Tag an official record `Program notice` and a media article `News`.
- **Other tickers:** these items come from program sources that affect several drone names. Grade UMAC by the bands here; other tickers follow their own Driver lines (GRADER.md, Counterparty items).
- **Not covered:** anything outside the four blocks keeps the rules above, including peer wins (Drone Dominance and Gauntlet results and orders to rivals, which keep the Competitors rules and get no `#UMAC` grade from these lines) and peer financings, sector budgets (spend estimates that name no program, budget line, bill, act or request; a topline defense budget move is not a sector budget and is graded under Defense budget), and non-US governments. NDAA drone and drone-parts sourcing provisions are graded under Defense budget.

### US drone rules
- **id:** `policy_tailwinds` (existing thesis driver; these lines widen it from own items to read-through items).
- **category:** regulator.
- **what counts:** a US rule, order or formal proposal on drones or drone parts that changes who may make, sell, import or fly them: the FCC Covered List and equipment-authorization rules for drones and their components (flight controllers, radios, cameras, motors, batteries), FAA drone operating rules such as the Part 108 BVLOS final rule, and sourcing bans. BIS drone export rules **do not apply to UMAC**: it sells parts to US builders and the sheet records no export line, so add no `#UMAC` grade for them. FCC Covered List rules that reach only routers, surveillance cameras or other gear, not drones or drone parts, are `out_of_scope` 0-15 (recorded negative). If the title and excerpt do not show whether the rule reaches drones or drone parts, open the document once before scoring above 39. The ET Docket 21-232 title ("Protecting Against National Security Threats to the Communications Supply Chain ...") alone never shows drone reach: grade on the abstract or body. Airworthiness directives, maintenance and inspection rules, airspace designations, information collections, Privacy Act notices, meetings and other routine FAA documents are `out_of_scope` 0-15 even when they name unmanned aircraft (recorded negative). Example: FAA final rule "Inspection Programs for Single-Engine Turbine-Powered Airplanes and Unmanned Aircraft; and Miscellaneous Maintenance-Related Updates" (Federal Register 2026-11-10, effective 2027-01-11) updates maintenance inspection programs: `out_of_scope`, about 10. Statutory drone sourcing provisions in an NDAA or appropriations act are graded under Defense budget, not here.
- **actors:** FCC, FAA.
- **Blue UAS lists (owner:2026-12-07):** DCMA's Blue UAS Framework List and Cleared List decide which parts US military drone builders may buy, and the FCC exempts listed items from the Covered List until 2028-01-01. So a change to these lists counts here as a US drone rule, with DCMA as an actor. That covers a list-wide removal or bar of parts in a category UMAC sells (flight controllers, ESCs, VTX, FPV cameras, motors, batteries), a new list rule (for example a phase-out of a chip used in flight controllers), the list's move or outage, or a change to the FCC exemption for listed items. With no UMAC part named, score Digest 70-79 under `policy_tailwinds`. This bullet never lowers an item the band below already scores: an FCC or FAA rule or order (including one on the exemption for listed items) and a sourcing ban in force keep Digest 80-89. An item that reports a UMAC part taken off or put back on the full list takes the Event ladder line "Blue UAS list removals and returns" (80-90) instead; it is graded there, outside Driver lines, so the Driver-lines cap does not apply. A list outage, a page error or a report later corrected is graded here (70-79) even when it names a UMAC part. A single rival part added or removed, with no list-wide change, stays under Competitors.
- **band:** final rule or order published (in force or with a set effective date): Digest 80-89, because it moves where US builders buy parts. NPRM or other formal proposal, or a statement of intent by the President or a cabinet member: 70-79. Credible report of a new pending step (a draft rule, a rule sent to or cleared by OIRA), named outlet and named agency: 70. A piece that only repeats a known status (Part 108 at OIRA since 2026-07-10) is a re-report under Copies.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `drv_fedreg_drone_rules` (Federal Register, FCC, FAA and BIS), but the line applies to any source.
- **worked example:** FCC rule "Protecting Against National Security Threats to the Communications Supply Chain Through the Equipment Authorization Program" (Federal Register 2026-09-11, 91 FR 57798; in force 2026-10-13): no new equipment authorization for any device, drones included, that contains a logic-bearing component made by a firm named on the Covered List (for example Huawei or Hikvision chips or modules). The rule is general, not a drone rule. It does not apply to the location-based Covered List entries (UAS and UAS critical components produced in a foreign country), so it adds nothing for foreign-made drones as such. Headlines must not call it a drone ban. Seen within 3 days of 2026-09-11: about 85, final 85, tag `Program notice`. A news item that it takes effect on 2026-10-13 is an update on the effective date. The audit found neither copy ingested; first seen now, the Federal Register record is over 21 days old: `late_first_sighting` when no earlier copy was graded, 85 - 15 = final 70; a news copy is `stale` (under 30).

### Presidential drone and airspace actions
- **id:** `presidential_drone_actions` (thesis driver added with these lines).
- **category:** policy.
- **what counts:** an executive order, proclamation or memorandum on drones or drone parts: drone production and sourcing, US airspace for drones, and Section 232 actions on drones and drone parts (tariffs or quotas on imported drones and parts). An order only on counter-UAS authority or airspace security **does not apply to UMAC** (it sells drone parts, not counter-drone systems): add no `#UMAC` grade.
- **actors:** the President; a White House fact sheet is a copy of the same action.
- **band:** signed order or proclamation: Digest 80-89 for a Section 232 action on drone parts, 75-85 for other drone orders. Statement of intent by the President or a cabinet member: 70-79. Credible report of a draft order, named outlet: 70.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `drv_whitehouse_actions` (whitehouse.gov presidential actions), but the line applies to any source.
- **worked example:** no audit row. Precedent: the executive order "Unleashing American Drone Dominance", signed 2025-06-06, a signed order on US drone policy. Seen within 3 days it would score about 80; it is now `stale`. The Federal Register copy of a presidential document is the same event as the White House item (core 8).

### Defense budget: appropriations, NDAA, reconciliation and CRs
- **id:** `ddp_flow` (existing thesis driver: UMAC's demand comes through OEM customers in DDP, SRR and Air Force drone programs).
- **category:** budget/program.
- **what counts:** US defense budget actions: Defense appropriations bills and acts, the NDAA, reconciliation bills, continuing resolutions (CRs) and the President's budget request. Two kinds count: (a) a bill, act, bill version or line that names, funds, cuts or blocks a drone program (Drone Dominance, SRR, small-UAS or one-way attack drone procurement), or carries an AUTONOMY LINES block from the official bill text, plus CR anomalies, new-start blocks and a lapse; (b) a topline defense budget move (owner, 2026-11-24: "Toplines should be in the digest"): a committee release or passage, a chamber vote, an enactment, a reconciliation defense total, a full-year CR or the President's request topline, with a dollar figure or a vote, even when it names no drone program. NDAA drone and drone-parts sourcing provisions are graded in this block, not under US drone rules. Only these govinfo bill versions are new stages: IH/IS introduced (for the NDAA, the chairman's bill), RH/RS reported, EH/ES passed a chamber, EAH/EAS amendments between the chambers and ENR enrolled (passed both chambers, not yet signed). Each is graded as an update on the earlier stage (core 8), never a duplicate of it. Any other version code (RDS/RDH received, RFS/RFH referred, PCS/PCH placed on calendar, RHR/RSR/EHR/ESR/IHR/ISR reprints, CPH/CPS, ATH/ATS, PP public print, sponsor changes, held at desk) repeats a stage already graded: `duplicate` of that stage's item, or under 40 when nothing was graded; if its AUTONOMY LINES totals differ from the earlier stage's, it is an update on those amounts. A second copy of the same version is a duplicate. Stages are matched by act and fiscal year, not by bill number: an NDAA or appropriations act often moves from the House bill to a Senate bill, and the final text can ride on a different vehicle bill. Deadline, shutdown or plan talk with no vote, release or new figure, and NDAA items that move no stage and no money (hearing notices, amendment filings, schedules), are `out_of_scope` 0-15 (context only: no calendar card or floor). The budget moves UMAC because its demand comes through the drone buys of its OEM customers, and NDAA sourcing provisions decide whose parts US military drones may use.
- **actors:** Congress (the House and Senate Appropriations and Armed Services Committees and their subcommittees, the Budget Committees for reconciliation, floor votes, conference), the President (request and signature), and the Secretary of War and DoW (requests, CR anomalies).
- **band:** enacted act or line that funds, cuts or blocks a drone program (CR anomalies and new-start blocks naming one included), or an enacted NDAA sourcing provision on drones or drone parts: Digest 75-89 (UMAC usually 75-79, one step from the program through its customers; 80-85 for an enacted sourcing provision on drone parts UMAC makes: motors, batteries, cameras, flight controllers or ESCs). New bill version or stage (committee report, chamber passage, conference text, enrolled bill) that names or funds a drone program or carries autonomy lines, or a dollar figure for a drone program stated by the President, a cabinet member or the Secretary of War: 70-79 (usually 70-74; 75-79 for a version with such a drone-parts sourcing provision). Topline defense budget move with a dollar figure or a vote that names no drone program: Digest 70-74 (74 for an enactment, a chamber passage, or a full-year CR passed by a chamber or enacted; 72 for the others). An item that fits two kinds takes the higher band. Enacted means signed into law. An ENR version (passed both chambers, not yet signed) takes the version band (70-79; 74 as a topline), never the enacted band. The signing (a White House item, news of the signing or the public law) is the enactment, graded as an update on the ENR (core 8), not a duplicate of it. An introduced version (IH/IS) takes the version band only when it names or funds a drone program or carries autonomy lines; otherwise it is 72 as a topline with a dollar figure. Credible report of pending action on any of these (named outlet, and a named committee, chamber or agency, or a named committee chair on the record): 70. Deadline, shutdown or plan talk: `out_of_scope` 0-15. Explainers, op-eds and re-reports: `duplicate` or under 40 (Copies).
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only. For this block the core 9 "sector budgets" exclusion is lifted too, for topline defense budget moves only.
- **sources:** `drv_govinfo_defense_bills` (govinfo bill versions), `drv_house_approps` (House Appropriations releases), `drv_senate_approps_def` (Senate Appropriations releases), `drv_ndaa_action` (NDAA news search), `drv_defense_budget_news` (topline and reconciliation news search) and `drv_defense_cr_drones` (CR news search), but the line applies to any source. Amounts come only from the item and its AUTONOMY LINES block; a request is never an appropriation.
- **worked example:** 2026-11-16, "Senate Appropriations Committee Releases Final Five FY 2027 Funding Bills": Senate Republicans release a Defense bill of about $1.1T (news figure) that folds in reconciliation priorities. A committee release with a topline figure: Digest 72 seen within 3 days (70-74 in the new bill version band if the release or bill text names a drone program or carries autonomy lines). It was missed; first seen 4-21 days late, final 70 (4.5 stops at 70); first seen more than 21 days late, the committee release is an official record: `late_first_sighting`, score minus 15.
  - 2026-11-17: the HASC chair says there is "no chance" the Pentagon gets its full $350B reconciliation request. A named committee chair on pending action, with a figure: credible report, 70, final 70 if first seen within 21 days; after that `stale`.
  - A `drv_govinfo_defense_bills` item for H.R. 3838 RH (FY2026 NDAA, reported in the House 2025-08-19, H. Rept. 119-231) with an AUTONOMY LINES block, for example "Outpost Uncrewed Surveillance System Increase [10,000]" ($10.0M, Other Procurement, Navy, SEC. 4101) and SEC. 1723 (an evaluation of foreign-adversary communications equipment, including UAS, listed as a provision with no amount): a new stage with autonomy lines, about 72 seen within 3 days. Its EH, the Senate's S. 2296 RS and ES, and the final text (enacted as S. 1071, P.L. 119-60, signed 2025-12-18) are new stages of the same FY2026 NDAA, each an update on the earlier stage. This FY2026 NDAA was enacted in 2025; any copy arriving now is `stale`.
  - 2026-10-14: Hegseth says the Pentagon needs $50B for mass drone production. This is a budget item, not DoW drone industrial policy: it is money Congress must appropriate, not a DoW loan, equity stake or production partnership. Graded here as a dollar figure for a drone program stated by the Secretary of War: about 72 seen within 3 days; first seen now it is over 21 days old and not an official record: `stale` (under 30).
  - Breaking Defense, October 2026 (day not verified): the FY2027 CR blocks over 150 new-start programs, including drone lines, until Congress acts (deadline Dec 11): about 75 seen within 3 days; now `stale` (under 30). The next step (a new CR, a drone anomaly, a full-year bill, a lapse) is a new event, graded fresh.
  - A `drv_govinfo_defense_bills` item for an RDS (received in Senate) or PCS (placed on Senate calendar) version with the same AUTONOMY LINES totals as the EH it repeats: `duplicate` of the EH item, or under 40 when nothing was graded (recorded negative).
  - 2026-11-09: Democrats plan to use the NDAA and the December deadline to shrink the defense budget. Plan and deadline talk with no vote, release or figure, and no NDAA stage or money: `out_of_scope`, about 10 (recorded negative).

### DoW drone industrial policy
- **id:** `dow_industrial_policy` (thesis driver added with these lines).
- **category:** policy.
- **what counts:** a Department of War industrial-policy action to build up US drone production: production loans or conditional loan commitments (Office of Strategic Capital), DoW equity stakes, and production partnerships or talks that bring in new or non-drone manufacturers (for example the automaker talks). It counts even when the counterparty is a rival or a non-drone company, because it changes who builds drones and buys parts. Not covered: ordinary contract awards and task orders; Drone Dominance or Gauntlet results, rounds, selections, phase lists and orders (including planned DDP order pools); SRR awards; and other program awards to a named vendor. These are peer wins, not this line: they keep the sheet's Competitors & read-through rules and get no `#UMAC` grade from these lines. A peer's private financing stays `out_of_scope`. A dollar figure the DoW asks Congress to fund (Hegseth's 2026-10-14 $50B for drone production) is a budget item, graded under Defense budget, not here.
- **actors:** the Department of War: the Secretary of War, the Pentagon, the Army, DIU and the Office of Strategic Capital, acting as lender, investor or production partner.
- **band:** signed production partnership, loan or conditional loan commitment, or equity stake: Digest 75-85. Statement of intent by the Secretary of War or another cabinet member: 70-79. Credible report of pending action (talks, a draft plan, a loan, stake or production partnership not yet signed), named outlet and named agency: 70.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `drv_drone_industrial_policy` (news search), but the line applies to any source.
- **worked example:** 2026-11-24 report (WSJ, found through Bing) that the Pentagon is in talks with GM and Ford to mass-produce military drones: credible report of talks with a named agency, 70, final 70 (4.5 stops at 70). UMAC fell about 7% that day; never write that or UMAC in published text. Example headline: "Pentagon in talks with GM and Ford to mass-produce military drones".

## Driver lines (owner:2026-12-15)
On 2026-12-15 the owner approved this line. It lets Department of War drone program pathways count for UMAC when the item does not name Unusual Machines: news on these named funding programs goes to Coverage for each covered name it affects. The shared rules of "Driver lines (owner:2026-11-24)" above apply to this block as written (overrides, timeliness, thesis lift, copies, published text, other tickers), except that this block's credible-report band is 72 (those items score 72, keep status `reported`, and `why` says "reported"). The "Not covered" list there still keeps peer wins out (Drone Dominance and Gauntlet results, selections and orders to rivals); the program lines and pathways themselves are graded here. Congressional bills and acts and the President's budget request stay under "Defense budget" above; this block covers the Department of War's own announcements, solicitations, memos and program budget figures. When both blocks cover an item, use the higher band.

### DoW drone program pathways
- **id:** `dow_program_pathways` (thesis driver added with these lines).
- **category:** budget/program.
- **what counts:** a Department of War announcement, solicitation, memo, budget figure or credible report that creates, funds, restructures or opens a competition in a named drone or counter-drone program: Drone Dominance product lines and pathways (short-range strike, mid-range strike, long-range strike, low-cost ISR, drone boats, underwater drones, ground drones, counter-unmanned systems), Project Agincourt, the Autonomous Warfare Command (AUTOWARCOM) and Defense Autonomous Warfare Group (DAWG), Replicator, and counter-UAS program funding. These are new sources of capital for the product lines the company sells (owner, 2026-12-15). Product-line fit for UMAC: components (motors, batteries, cameras, VTX, flight controllers, ESCs) for small strike and ISR drones: short-range strike and FPV, and low-cost ISR, through the US drone builders it supplies. UMAC's parts demand follows the US drone builders' program orders (`ddp_flow`). A line UMAC does not sell (counter-unmanned systems, drone boats, underwater drones, ground drones, long-range strike), in an item that names no line it does sell, is out of scope for UMAC: no `#UMAC` grade. Not covered (no `#UMAC` grade from this block; the rules above apply): results, selections, phase lists and orders naming rivals only (peer wins), peer financings, and program awards to a named vendor.
- **actors:** the Department of War: the Secretary of War, the Pentagon, DIU, the Drone Dominance program, the Autonomous Warfare Command and the Defense Autonomous Warfare Group. A war.gov release or memo is the official record.
- **band:** announcement or official record that funds or opens a product line or competition UMAC's products fit, with a dollar figure: Digest 80-89 (85+ when that line's own figure is $1B or more). The same without a dollar figure, or a program-structure change (a new command, a new pathway) with no product-line fit stated: 75-79. The 75-79 structure band is for items that name no specific product line (a new command or group, a program-wide restructuring); a new pathway or line UMAC does not sell stays `out_of_scope`, with no `#UMAC`. Credible report of pending action (named outlet and named agency): 72. A line UMAC does not sell, in an item with no line it does sell: `out_of_scope`, no `#UMAC`.
- **Orders for Project Agincourt or the Autonomous Warfare Command (core 4.2.7):** an official order, memo or directive of the President or the Department of War that creates, directs, funds or sets binding milestones for either one, the White House's or the Department's own release on it, or the first credible report of it, scores 90 or more for UMAC with `floor:autonomy_order`, whenever UMAC is in the item's `affects` or the row is UMAC's. The bands and the product-line fit above, the "Presidential drone and airspace actions" block, "never above 89" and the timeliness rule do not hold such an order lower. The shared Copies rule and the copies line under **sources** do not apply to it: it is a `duplicate` only of a copy graded 90 or more, as core 4.2.7 says. A speech, event, interview, opinion, progress story or repeat is not an order and keeps the bands above.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `pn_breakingdefense`, `pn_defensescoop`, `pn_defensenews_unmanned`, `pn_wargov_news` and `pn_wargov_releases` (term-filtered program feeds), but the line applies to any source. These items reach several names at once; grade UMAC by this block, other tickers by their own. Copies: the war.gov release is canonical over trade-press copies of the same announcement; later copies are `duplicate` of the first graded copy (the shared Copies rule).
- **worked example:** 2026-12-15, Breaking Defense: "Hegseth announces 8 Drone Dominance pathways and product lines" (short-range strike $1B, mid-range strike $700M, long-range strike $1.5B, low-cost ISR $360M, drone boats $1.2B, underwater drones $1.4B, ground drones $660M, counter-unmanned systems $4.9B). UMAC's lines are short-range strike ($1B) and low-cost ISR ($360M), reached through its drone-builder customers: a fitting line of $1B or more, about 85 seen within 3 days; first seen 4-21 days late, 4.5 applies but never below 70, final 70 or more; over 21 days, `stale`. The counter-unmanned line alone gives a `#<TICKER>` grade only to a name that sells counter-unmanned systems.

## Blue UAS list changes (owner:2026-12-07)
On 2026-12-07 the owner approved two lines for changes to DCMA's Blue UAS Framework List and Cleared List (owner, 2026-12-07: "US restrictions or removal thereof are highly important to UMAC."). They are stated where they apply and not repeated here: the Digest line "Blue UAS list removals and returns" under Event ladder (a UMAC part taken off or put back on DCMA's full list: 80-90), and the "Blue UAS lists" bullet under Driver lines, US drone rules (list-wide changes, list rules and list outages: 70-79; FCC and FAA rules and orders and sourcing bans in force keep 80-89). A page error or a corrected report is an outage, never a removal. Both only raise scores. The overrides are those in the front-matter entry; everything else in core applies.

## Source coverage gaps
Collector and polling notes moved to `sources/UMAC.md` (worker doc). Only the facts that affect freshness and the canonical choice stay here:
- `unusual` carries 8-Ks only. A 10-Q, S-3, proxy, Form 4, Form D or 13G may first reach the grader through press or another source. Grade it on its own event date. A missing expected filing is never `insufficient_evidence`.
- `unusual_press` arrives in late bursts from a page rendered by JavaScript, often without body text. Use the same-day 8-K exhibit as canonical when it exists. Gate press copies on event date (see Noise patterns).
- Counterparty releases (Draganfly, Powerus, XTI, XTEND) can be the first record of a UMAC event. They are on-entity when they name "Unusual Machines", "Fat Shark" or "Rotor Riot".

## Grader notes
- **GAAP net loss.** The Q3 GAAP net loss of $25.0M (-$0.50/share) was mostly an $18.4M unrealized loss on short-term investments plus $5.5M of stock compensation. The headline should lead with revenue, gross margin and the target, and label the unrealized loss literally. Never call it an operating miss.
- **"Targets" are not formal guidance.** Write "target", not "guidance". The $25M Q4 figure came from the call, not the letter, so it is a `mgmt_claim` until printed. A change to the target is graded by the core guidance rule only when the company states it.
- **Investee customers.** Powerus and XTEND are customers and investees, and Red Cat is a related party. State both facts in the item and draw no inference.
- **Unnamed-customer POs** (for example 2026-01-15, $2.1M) are graded on p by the core table. Write "unnamed customer" in `why`, apply no `floor:order`, and never attribute the order to a customer the release does not name.
- **Covered pairs.** A Powerus PO or Draganfly stake produces one object per ticker (`#UMAC`, `#PUSA` / `#DPRO`) with `also:` flags.
- **Old sheet facts that are stale:**
  - The Upgrade acquisition is closed, no longer pending.
  - Camera production moved from late 2026 to early 2027.
- **Removed in rev2** (sheet-local restatements of core bands with no owner mark):
  - The "Borderline $0.64–3.2M" order band.
  - Acquisition closings as Lead.
  - The 5%/15% dilution thresholds.
  - Per-form floors for 1.01, 2.01, 3.02, 424B5, 4.01 and Form 4.
  - The 70 calendar score (now fixed 75).
  - The auditor-change 60 (now 50).
- **Currency.** All amounts are USD (`fx_as_of` 2026-11-18). Draganfly stake amounts are in US$; Draganfly's own revenue base is in C$ on the DPRO sheet. Rotor Lab is Australian, but its consideration is in UMAC shares valued in US$.
