---
ticker: DPRO
name: Draganfly Inc.
as_of: 2026-11-18
asset_class: operating
filer: foreign private issuer, MJDS (40-F / 6-K / SUPPL); Canadian filings on SEDAR+; CIK 0001786286; FY ends Dec 31; listed Nasdaq DPRO, CSE DPRO, FSE 3U8
base_usd: 5720000             # B: latest quarter x4 (Q3 2026 C$2,048,425 x4 = C$8,193,700) at cad_usd below; core 4.2.1 order (no guidance is given)
base_cad: 8193700             # C$ value of B; re-convert at the event-date rate when a score sits on a band edge
base_basis: "Q3 2026 revenue x4 (C$8.19M) at Bank of Canada USD/CAD 1.4326 (2026-11-18); Q3 release and interim 6-K 2026-11-10"
base_date: 2026-11-10
# no alt_base: LTM C$8,937,214 (Q4'25 C$1,912,199 + 9M'26 C$7,025,015) ~ US$6.24M and FY2025 C$7,731,163 ~ US$5.40M both sit within ~10% of B; lead would move only between ~US$0.54M and ~US$0.62M
tiny_usd: 57200               # 1% of B (B < $100M), ~C$81.9K
lead_usd: 572000              # 10% of B, ~C$819K
small_base: true              # B < $25M in USD: core 4.2.1 small-base rule applies (named paying customer, contract or deployment >= 70 without a value)
shares_outstanding: 39142756  # 2026-09-30, Q3 interim statements (6-K 2026-11-10, Ex.99.1); the MD&A dated 2026-11-10 gives no later count. Also 5,753,983 warrants, 1,686,176 RSUs, 21,944 options. d 5% = 1.96M; 10% = 3.91M; 20% = 7.83M shares
cash_usd: 89770000            # C$128,605,465 at 2026-09-30 x cad_usd; working capital C$144,232,724; capital is judged on d, never on cash (core 4.2.2)
market_cap_usd: null          # compute as shares_outstanding x the last Nasdaq (US$) close on the event date; never assume a price
fx_as_of: 2026-11-18
reporting_currency: CAD       # results in C$ (MD&A: amounts in Canadian dollars unless otherwise noted); financings and Skip Dynamix terms are in US$
cad_usd: 0.6980               # 1 / Bank of Canada daily USD/CAD 1.4326, 2026-11-18
terms: ["Draganfly Inc.", "Draganfly Innovations Inc.", "Draganfly Innovations USA", "Draganfly Defense USA", "Dronelogics", "Dronelogics Systems", "Skip Dynamix", "Flex FPV", "Draganfly Flex", "Commander 3XL", "Draganfly Commander", "Draganfly Heavy Lift", "Draganfly Apex", "Astiia"]
aliases: ["$DPRO", "Draganfly", "3U8"]
removed: ["drone delivery canada", "savve"]   # news-monitor coverage.js DPRO terms; neither is a Draganfly entity
traps:
  - {term: "DPRO", case: sensitive, rule: "ticker or cashtag only (Nasdaq and CSE)"}
  - {term: "3U8", case: sensitive, rule: "Frankfurt ticker only"}
  - {term: "Dragonfly", case: insensitive, rule: "not Draganfly; reject Dragonfly Energy, NASA's Dragonfly mission and other Dragonfly drones"}
  - {term: "Orca", case: insensitive, rule: "only alongside Draganfly or Skip Dynamix; reject Boeing's Orca XLUUV"}
  - {term: "Flex|Commander|Heavy Lift|Apex|Blitz", case: insensitive, rule: "only alongside 'Draganfly' or the full model name (Flex FPV, Commander 3XL)"}
  - {term: "Astiia", case: insensitive, rule: "Draganfly's Low-Cost Tactical ISR UAS system; a CanadaBuys or DND item naming Astiia counts without 'Draganfly'"}
  - {term: "Mountain Horse Solutions|Global Ordnance|F4 Defense International|Prime Strategic Holdings|Razon Group|DoD Solution|ACSL", case: insensitive, rule: "partners, not DPRO entities; match only when Draganfly is named in the same item"}
  - {term: "Volatus|Unusual Machines|Red Cat", case: insensitive, rule: "peers and investor, not DPRO entities; count only when Draganfly is named (a UMAC-DPRO deal is covered-to-covered), or, for Volatus, when Canadian drone lines (owner:2026-12-18) cover the item"}
thesis_drivers: [ddi_callups, inflection_timing, dow_adoption, cash_burn, gross_margin, us_drone_rules, presidential_drone_actions, dow_program_pathways, canada_drone_competition]   # us_drone_rules, presidential_drone_actions: read-through only, Driver lines (owner:2026-11-24); dow_program_pathways: read-through only, Driver lines (owner:2026-12-15); canada_drone_competition: read-through only, Canadian drone lines (owner:2026-12-18)
open_items:
  - {id: ye_opportunities, what: "Announcements on at least two more opportunities the CEO said to expect before year-end (Q3 call)", expires_at: 2026-12-31}
  - {id: ddi_callup, what: "First Low-Cost Tactical ISR UAS (DDI) call-up or option exercise beyond the 100 firm systems", expires_at: 2027-12-31, note: "sheet calendar says 'rolling, 2026-12 to 2027'; end-2027 set by sheet author, needs_owner"}
  - {id: canada_rfps, what: "First outcome, either way, of the 19 Canadian military RFPs Draganfly says it is in", expires_at: 2027-12-31, note: "set by sheet author, needs_owner"}
  - {id: heavy_lift_commercial, what: "First commercial Heavy Lift sale enabled by the FAA Section 44807 exemption (2026-09-01)", expires_at: 2027-12-31, note: "set by sheet author, needs_owner"}
  - {id: dow_repeat, what: "Repeat order from a DoW Heavy Lift or Commander 3XL customer (first sales announced 2026-10-27)", expires_at: 2027-12-31, note: "set by sheet author, needs_owner"}
  - {id: philippines_definitive, what: "Definitive Philippine JV agreements with Prime Strategic Holdings (Razon Group) signed, or the framework ended", expires_at: 2027-06-30, note: "no date disclosed; sheet-author default, needs_owner"}
  - {id: skip_earnout, what: "Skip Dynamix earn-out milestones (up to US$2.5M, cash or up to 80% in shares at US$6.46): met or missed", expires_at: 2027-06-11, note: "milestone dates not disclosed; first anniversary of the 2026-06-11 close (founders' payment-share condition) used, needs_owner"}
  - {id: inflection_2027, what: "Revenue inflection guided to 'Q2, particularly Q3 2027' (Q3 call): reaffirmed, delivered or slipped again", expires_at: 2027-11-15, note: "covers the Q3 2027 print (2026 cadence: Q3 on 2026-11-10); a slip is a lead-level negative"}
  - {id: ddp_next_phase, what: "Next Drone Dominance phase result for a Mountain Horse or Global Ordnance entry carrying the Draganfly Flex, either way", expires_at: 2027-12-31, note: "2027, dates TBD; set by sheet author, needs_owner"}
groups: [earnings_calendar]   # the body's 'earnings_dates' key is not a core key (core §8); no custom dpro_<slug> key is declared
owner_marks:
  - {line: "Driver lines", mark: "owner:2026-11-24", overrides: "core 1 out-of-scope rule for policy and budgets, the core 9 read-through boundary and, for topline defense budget moves only, its sector-budgets exclusion, the core 4.5 timeliness deduction below 70 for Digest items, and the core 4.1 reported deduction and prospective cap for the credible-report bands only, for US drone rules, presidential drone and airspace actions, the defense budget (appropriations, NDAA, reconciliation and CRs, including topline moves), and DoW drone industrial policy only"}
  - {line: "Driver lines", mark: "owner:2026-12-15", overrides: "core 1 out-of-scope rule for policy and budgets, the core 9 read-through boundary, the core 4.5 timeliness deduction below 70 for Digest items, and the core 4.1 reported deduction and prospective cap for the credible-report band only, for DoW drone program pathways (Drone Dominance product lines and pathways, Project Agincourt, AUTOWARCOM and DAWG, Replicator, and counter-UAS program funding) only"}
  - {line: "Canadian drone lines", mark: "owner:2026-12-18", overrides: "core 1 out-of-scope rule for peers, competitors, policy and budgets, the core 9 read-through boundary (peer wins and sector budgets included), the core 4.5 timeliness deduction below 70 for Digest items, the core 4.1 reported deduction for the credible-report band only, and the core 9 published-text rule for the Rival award label in why only, for federal Government of Canada drone, counter-drone and uncrewed-system awards, programs and budgets, and rivals' news on those awards, only"}
---

# DPRO — Draganfly Inc.
_Researched 2026-11-18. Listed on Nasdaq (DPRO), CSE (DPRO) and FSE (3U8). SEC CIK 0001786286. Canadian foreign private issuer: files 6-K, 40-F and SUPPL (MJDS prospectus supplements) with the SEC, and its Canadian filings go to SEDAR+. Fiscal year ends Dec 31. Q4/FY2026 results are expected in late March 2027; the FY2025 results and 40-F were both released 2026-03-24 ([EDGAR](https://www.sec.gov/Archives/edgar/data/1786286/000149315226012377/ex99-2.htm)). The 2026 prints came on 2026-05-11 (Q1), 2026-08-10 (Q2 call) and 2026-11-10 (Q3), so Q1 2027 is expected around 2027-05-10._

## Identity & matching
- **Legal entities:**
  - Draganfly Inc. (parent, Saskatoon).
  - Draganfly Innovations Inc. (operating company, named in Canadian procurement records).
  - Draganfly Innovations USA Inc. (US contracts).
  - **Draganfly Defense USA, Inc.**, a dedicated US defense subsidiary announced 2026-10-12. Its chairman is Thomas Modly, former Under Secretary and Acting Secretary of the Navy, who left the Draganfly Inc. board to take the role. Its president is BGen (ret.) AJ Pasagian, appointed 2026-08-25 ([release](https://draganfly.com/press-release/draganfly-establishes-dedicated-u-s-defense-subsidiary-appoints-former-under-secretary-acting-secretary-of-the-navy-thomas-modly-as-chairman/)).
- **Units:**
  - Dronelogics Systems (Burnaby, BC).
  - Skip Dynamix drone business: an asset purchase signed 2026-05-18 and closed 2026-06-11 for up to US$7.525M (US$2.525M cash, US$2.5M in shares, up to US$2.5M earn-out). It brings the Orca fixed-wing drone ([release](https://draganfly.com/press-release/draganfly-completes-acquisition-of-skip-dynamix/)).
- **Products:** Flex FPV, Apex, Commander 3XL, Heavy Lift, Orca, Blitz optical payloads (launched 2026-05-19) and Astiia, the system Draganfly says it will supply under Canada's Low-Cost Tactical ISR UAS contract.
- **ACSL:** Draganfly is Japanese maker ACSL's exclusive distributor for Canada (2026-05-07).
- **Context guards:** Orca, Flex, Commander, Heavy Lift, Apex and Blitz count only alongside "Draganfly" or the full model name. Orca is also Boeing's XLUUV.
- **Reject these collisions:**
  - "Dragonfly": Dragonfly Energy, NASA's Dragonfly mission and other Dragonfly drones.
  - The terms "drone delivery canada" and "savve" in news-monitor `coverage.js` DPRO terms: neither is a Draganfly entity, so remove both.
- **Partners count only when Draganfly is named:** Mountain Horse Solutions, Global Ordnance, F4 Defense International, Prime Strategic Holdings/Razon Group, DoD Solution, ACSL.

## What the stock trades on
1. **Converting Canadian defence selections into funded call-ups.** The Low-Cost Tactical ISR UAS contract (Defence Drone Initiative, announced 2026-09-11) runs five years with 100 firm systems and options for up to 4,900 more, about C$24-25M if every option is exercised. Other vendors were also awarded, including Volatus. Draganfly says it is in 19 Canadian military RFPs.
2. **The revenue inflection date.** On the Q3 call management moved it to "Q2, particularly Q3 2027", about a year later than before, citing slow US funding and slow Canadian program development ([call summary](https://www.thestockobserver.com/?p=8991238)). Every order or slip is read against this date.
3. **US Department of War adoption.**
   - Flex FPV with DoW units: two more units selected it on 2026-05-08.
   - First Heavy Lift sales and Commander 3XL sales to an existing DoW Flex customer across "multiple Light Infantry Divisions" (2026-10-27).
   - The DEVCOM ARL counter-UAS development contract with F4 Defense (selected 2026-05-20).
   - The Drone Dominance Program, where the Mountain Horse entry carrying the Draganfly Flex did **not** make either Gauntlet II top-5 board ([DefenseScoop 2026-09-18](https://defensescoop.com/2026/09/18/drone-dominance-program-gauntlet-2-results/), [SSD 2026-09-25](https://soldiersystems.net/2026/09/25/drone-dominance-program-announces-gauntlet-ii-results/)).
4. **Cash and burn.** Cash was C$128.6M against a Q3 net loss of C$12.8M (C$30.5M for 9M). M&A, strategic investments and dilution decide what that cash is worth per share.
5. **Gross margin and mix.** Q3 gross margin was 6.3% reported and 24.2% excluding the C$366,609 inventory write-down. The year-on-year revenue decline was mainly in services.

## Materiality bases
- **Revenue base: C$8.19M**, the latest quarter ×4 (Q3 2026 revenue C$2,048,425, down 5.0% YoY). No guidance is given.
  - LTM revenue is about C$8.94M: 9M 2026 of C$7,025,015 plus Q4 2025 of about C$1.91M.
  - FY2025 revenue was C$7,731,163.
  - Source: [Q3 release 2026-11-10](https://capital.com/en-gb/news/draganfly-announces-third-quarter-results).
- **Backlog:** not disclosed. The DDI option ceiling of about C$24M is not backlog.
- **Liquidity (2026-09-30):** cash C$128,605,465, working capital C$144,232,724, 39,142,756 shares outstanding (29,344,775 at 2025-12-31). Raises in 2026:
  - US$50M registered direct, 7.15M shares at US$7.00, priced 2026-02-25 and closed about 2026-02-27.
  - US$10M registered direct, 1,869,159 shares at US$5.35, US$5M each from Unusual Machines and a US fund. Announced 2026-09-28, closed 2026-09-29 per the company's "Closing" release.
- **Order thresholds** (test against total or obligated value; note the annual rate separately):

| Line | Rule | Value |
|---|---|---|
| Tiny | 1% of base (the base is under C$100M) | below about C$80K |
| Meaningful | | about C$250K and up |
| Lead | 10% of base | C$0.82M or more (about US$0.6M) |
| Lead, no value needed | A first production-scale buy, a new agency or country, or a call-up exercising the 4,900-unit option | |

- **Capital events** are scored on dilution against 39.1M shares, the discount to market, structure and counterparty, never against the cash pile.

## Event ladder for this name
- **Lead (90-100)**
  - A funded order of C$0.8M or more.
  - DDI call-ups or option exercises.
  - A named DoW program award.
  - Acquisition of Draganfly, or Draganfly buying a company with revenue.
  - An inflection-timing change or results miss on the print day.
  - Example: "Draganfly Selected by Government of Canada to Supply Low-Cost Tactical ISR UAS to the Canadian Armed Forces", 2026-09-11 ([nasdaq](https://www.nasdaq.com/press-release/draganfly-selected-government-canada-supply-low-cost-tactical-isr-uas-canadian-armed)).
- **Digest (70-89)**
  - Same-day quarterly results (floor 80, figures first).
  - Follow-on US defense orders without values.
  - FAA or Transport Canada approvals that unlock sales.
  - Financings of 5% dilution or more, or with a strategic investor.
  - CEO, CFO or President changes.
  - Qualification on a procurement vehicle.
  - Drone Dominance results either way.
  - Examples:
    - "Draganfly Announces Third Quarter Results", 2026-11-10 ([nasdaq](https://www.nasdaq.com/press-release/draganfly-announces-third-quarter-results-2026-11-10)).
    - "Draganfly Announces U.S. Defense Sales Across Heavy Lift and Commander 3XL Platforms", 2026-10-27: first Heavy Lift sales, no values or units ([release](https://draganfly.com/press-release/draganfly-announces-u-s-defense-sales-across-heavy-lift-and-commander-3xl-platforms/)).
    - "Draganfly Announces Strategic Investment from Unusual Machines and a Leading U.S. Investment Fund", 2026-09-28: 1.87M shares, about 6.4% of pre-deal shares. This is covered-to-covered, so it is also Tier 1 for UMAC.
    - "Draganfly Secures Milestone FAA Section 44807 Exemption for Heavy Lift Drone Platform", 2026-09-01: commercial operations over 55 lb.
    - "Draganfly Selected for All Five Capability Streams of Canada's New Defence Drone Initiative Marketplace", 2026-09-08.
- **Borderline (40-69)**
  - Non-binding frameworks and joint ventures with a named counterparty but no value. Example: "Draganfly Signs Exclusive Agreement to Provide Drone Manufacturing in the Philippines", 2026-11-16, with Prime Strategic Holdings (Razon Group). Definitive agreements are still pending ([DroneXL](https://dronexl.co/2026/11/16/draganfly-philippines-drone-manufacturing-prime-strategic/)). Label it "framework".
  - Minority strategic investments of undisclosed size. Example: DoD Solution (AURA autonomy), 2026-10-13. Its pre-seed round totalled about US$2.1M; Draganfly's share was not disclosed.
  - Subsidiary formation or board-level appointments. Example: Draganfly Defense USA and the Modly appointment, 2026-10-12.
  - Association and readiness programs, which are MOU-like: SRLEEA drone-readiness partnership (2026-07-27) and IACLEA program (2026-06-25).
  - Flagship product launches, 55-65. Example: Blitz payloads, 2026-05-19.
  - Distribution agreements. Example: ACSL Canada, 2026-05-07.
- **Reject (<40)**
  - Sub-officer hires. Example: "Draganfly Appoints Colonel (Ret'd) Kevin Leblond to Lead Canadian Defence and Security Initiatives", 2026-09-09; about 35.
  - Conference presentations.
  - "Positioned to support" releases about government budgets.
  - Bare 6-K receipts.
  - Third-party recaps after more than 72 hours.

## Always surface (floors)
- **6-K exhibits 99.1/99.2** (interim financial statements and MD&A): rank with figures, floor 80 on the print day.
- **Earnings-date or shareholder-call notices:** fixed 75, `floor:calendar`, group_key earnings_dates. Example: "Draganfly to Host Third Quarter 2026 Shareholder Update Call", 2026-11-06.
- **Offering paperwork:** SEC form SUPPL (two were filed 2026-09-28 for the UMAC deal), F-10/F-3 shelf filings and pricing 6-Ks. Floor 70.
- **Canadian defence awards:** any Canadian Armed Forces or DND award, call-up, CanadaBuys notice, or DDI news naming Draganfly or Astiia. Floor 75, even without a company release.
- **Drone Dominance results** for Mountain Horse or Global Ordnance entries that include the Draganfly Flex: floor 70. A miss is bad news.
- **Going-concern, delisting, Nasdaq minimum-bid or cease-trade notices:** floor 85.

## Noise patterns
- **Bare EDGAR titles.** "Draganfly Inc.: 6-K filed YYYY-MM-DD" makes up 55 of the 70 DPRO rows first seen since 2026-08-20 (news-monitor-db).
  - On 2026-08-31, edgar_dpro delivered 40 rows with one crawl timestamp: 39 6-Ks dated back to 2025-10-24, plus the 2026-03-24 40-F. All were notified=1.
  - Rule: apply the event-date gate (stale, below 10). Otherwise treat a 6-K as a duplicate of its same-day release (null score, canonical = release) unless its exhibits add figures.
- **WordPress template junk.** On 2026-07-09 the old `draganfly` source seeded five 2018-19 template posts ("Hello world!", "Take the risk or lose the chance", "We rise by lifting others"). All were notified=1. The source moved to the Nasdaq JSON on 2026-09-01. Treat any of these titles as junk (null score).
- **Late re-surfacing.** The Pasagian appointment was published 2026-08-25 and first seen 2026-09-17. Score on the event date; it is a late repost.
- **Conference and promotion.** Example: "Draganfly to Present at 2026 Raymond James Aerospace, Defense & Government Services Conference", 2026-10-08. Score below 25 as promotional.
- **"Positioned to support" budget PRs.** These are claims with no order behind them; score below 30. Examples: "[uniquely positioned to support Canada's new $2 billion military commitment to Ukraine](https://draganfly.com/press-release/draganfly-uniquely-positioned-to-support-canadas-new-2-billion-military-commitment-to-ukraine-with-advanced-drone-and-tactical-capabilities/)" and the "$80 billion defence modernization package" release.
- **Humanitarian, medical or "milestone" demos with no funded scope:** score below 35.

## Catalyst calendar
- **By 2026-12-31:** the CEO said on the Q3 call that he expects announcements on at least two more opportunities before year-end.
- **Rolling, 2026-12 to 2027:**
  - DDI follow-on call-ups beyond the initial 100 systems.
  - Outcomes of the 19 Canadian RFPs.
  - Commercial heavy-lift sales enabled by the FAA 44807 exemption.
  - Repeat orders from DoW Heavy Lift and Commander 3XL customers.
- **Unknown date:** definitive Philippine JV agreements with the Razon Group.
- **Skip Dynamix earn-out milestones** (up to US$2.5M): dates not disclosed.
- **Late March 2027:** Q4/FY2026 results and 40-F.
- **About 2027-05-10:** Q1 2027 results.
- **Q2-Q3 2027:** the guided revenue inflection. A slip is a lead-level negative.
- **2027, dates TBD:** the next Drone Dominance phase. DDP plans orders for about 60,000 drones from Gauntlet II top performers, which do not include Draganfly.
- **Possible:** the CEO says Draganfly is studying acquisitions.

## Customers, programs, agencies & counterparties
- **Canadian Armed Forces / DND and the Defence Drone Initiative (DDI) Marketplace:** the primary revenue thesis. The Low-Cost Tactical ISR UAS contract (Astiia) is the key line.
- **US Department of War units:**
  - The existing Flex customer across multiple Light Infantry Divisions, now buying Heavy Lift and Commander 3XL.
  - The two DoW units that selected Flex FPV (2026-05-08).
  - DEVCOM Army Research Laboratory counter-UAS development, through F4 Defense International.
- **Drone Dominance Program (DDP; results posted by DIU):** entered through Mountain Horse Solutions. Global Ordnance is a separate defense-prime partner.
- **SRLEEA and IACLEA:** public-safety channels. Count only enrolled agencies that place orders.
- **Channel and licensing partners:** Prime Strategic Holdings (Razon Group, Philippines) and ACSL (Canadian distribution).
- **Unusual Machines (UMAC):** investor (US$5M at US$5.35, closed 2026-09-29).

## Competitors & read-through
- **Volatus Aerospace (TSXV: FLT):** also awarded a five-year Low-Cost Tactical ISR UAS contract with 100 systems in its first tranche. Its call-ups show how Canada splits DDI money. The owner flagged Volatus in old Zenith feedback as "the best proxy competitor to Draganfly in Canada".
- **Canadian drone rivals** (graded under "Canadian drone lines" below, owner:2026-12-18):
  - AVSS (Aerial Vehicle Safety Solutions; private, Fredericton NB, manufacturing in Ottawa): its Drone D1 is in the 2026-09-10 DDI award round; C$7.6M through Innovative Solutions Canada for 840 FPV drones for CAF testing (2026-12-17).
  - FPDynamics (private, Toronto): says it won a five-year Low-Cost Tactical ISR UAS contract for its FP-X, 100 firm and options for 4,900 (2026-10-02); it was not in the 2026-09-10 Prime Minister's list.
  - Objexis AI (private, Oakville): its MAQ-C is in the 2026-09-10 DDI award round; C$375,000 urban drone-detection prize (2026-02-18).
  - Robotics Centre (private, Ottawa): C$4.5M for 80 Shuriken drones for the Army's light forces (2026-11-17).
  - Sentinel R&D (Hamilton): builds Airlogix drones for Ukraine under the Canada-Ukraine arrangement of 2026-05-29.
  - Canadian government drone winners in categories Draganfly does not sell: Beonyx and Twenty20 Insight (DDI ground vehicles), Dominion Dynamics (marine mine-hunting drone, 2026-12-04), MDA Space (Navy ship-based Class-2 UAS, 2025-08-05).
- **Red Cat (RCAT):** the main rival for US FPV and small-ISR buys.
- **Gauntlet II leaders** (Neros, Perennial Autonomy, XTEND, ORQA US, Vector, ModalAI, Hyperscale, Skycutter, Swarm Defense): their DDP order flow is share Draganfly did not win.

Peer items are out of scope for this grader, except where an owner-marked block below covers them. Grade them for DPRO only when Draganfly or its product is named in the source, or when one of these blocks covers the item. US government drone actions (drone rules, presidential drone actions, appropriations, NDAA, reconciliation and CR actions that name a drone program or move the defense topline, DoW drone industrial policy such as a DoW loan, equity stake or production partnership for a peer) are graded under "Driver lines" below (owner:2026-11-24). Federal Government of Canada drone, counter-drone and uncrewed-system awards, call-ups, programs and budgets, whoever the vendor, and rivals' own news on those awards (Volatus call-ups and the Canadian drone rivals above) are graded under "Canadian drone lines" below (owner:2026-12-18). UMAC items count for DPRO only when they name DPRO.

## Driver lines (owner:2026-11-24)
On 2026-11-24 the owner approved these lines (Round 7 Phase 1a, the drone group). They let four kinds of US government drone news count for DPRO when the item does not name Draganfly. Draganfly is a Canadian issuer that sells Flex FPV, Heavy Lift and Commander 3XL drones to US Department of War units, has a new US defense subsidiary (Draganfly Defense USA, 2026-10-12), holds an FAA Section 44807 exemption for Heavy Lift, and moved its revenue inflection to Q2-Q3 2027 citing slow US funding. So US drone rules, presidential orders, Defense budgets and DoW production policy move its US sales. Its main thesis is Canadian (DDI), so these US items sit at the low end of each band. The pattern is GRRR.md "Policy read-through" (owner:2026-11-24), cited as the precedent and not repeated here. The Defense budget block also counts topline defense budget moves that name no drone program (owner, 2026-11-24: "Toplines should be in the digest").

Shared rules for the four blocks:
- **Overrides:** for items a block covers, and only those (core 12.1): the core 1 out-of-scope rule for policy and budgets, the core 9 read-through boundary, the core 4.5 deduction below 70, and, for the credible-report bands only, the core 4.1 `reported` deduction and `prospective` cap: those items score the band (70), keep status `reported`, and `why` says "in talks" or "draft". Everything else in core applies: entity checks and traps, core 8 freshness and dedupe, and the output contract. For the Defense budget block only, the core 9 "sector budgets" exclusion is lifted too, for topline defense budget moves.
- **Timeliness (core 4.5):** apply 4.5 as usual, but it never takes an item scored in a Digest band of these lines (70-89) below 70: score 70, not 65. This is sheet text, not a core floor: flag no `floor:` id. Over 21 days at first sighting, core 8 applies unchanged (`stale`, or `late_first_sighting` for an official record). Bands below 70 take the full deduction. Worked-example scores are final scores, after 4.5 or core 8.
- **Thesis lift (core 4.4):** the bands below already include it. List the block's `id` in `thesis_drivers_hit`, but add no +5-15 and no rung on top. Core 4.3 novelty does not stack on these bands either. A Driver-lines item never scores above its block's band, and never above 89.
- **Copies:** the official record (Federal Register, White House, enacted text, committee release, DoW release) is canonical over news of the same action (core 8). Explainers, op-eds, law-firm alerts and re-reports are `duplicate` of the first graded copy, or under 40 when nothing was graded before. This covers copies of an official record, of an item already graded, or of a known status (a rule that has been at OIRA for months). A news report of a new pending step (talks, a draft rule or order, an expected CR) is not a re-report: the first copy graded takes the credible-report band, even when it cites another outlet ("per WSJ", ": WSJ", "reportedly"), and later copies are `duplicate` of it. A copy that adds a fact (an effective date, a named program, a dollar figure) is an update on that fact.
- **Published text:** facts only (core 9). Never write Draganfly, DPRO, Flex, Heavy Lift, Commander 3XL or Astiia unless the item names them. Tag an official record `Program notice` and a media article `News`.
- **Other tickers:** these items come from program sources that affect several drone names. Grade DPRO by the bands here; other tickers follow their own Driver lines (GRADER.md, Counterparty items).
- **Not covered:** these lines are US only. Canadian government drone items (DND and other federal awards, call-ups, programs and budgets, for example the Budget 2026 Defence Drone Initiative line, 2026-11-05) and rivals' Canadian government drone awards, Volatus call-ups among them, are graded under "Canadian drone lines (owner:2026-12-18)" below; peer results and other Canadian items keep the rules above. US peer wins (Drone Dominance and Gauntlet selections, phase lists, results and orders, and other rival awards) and peer financings also keep the rules above and get no `#DPRO` grade from these lines, as do sector budgets (spend estimates that name no program, budget line, bill, act or request).

### US drone rules
- **id:** `us_drone_rules` (thesis driver added with these lines).
- **category:** regulator.
- **what counts:** a US rule, order or formal proposal on drones or drone parts that changes who may make, sell, import or fly them: FAA drone operating rules (Part 108 BVLOS and similar, and rules on heavy drones over 55 lb, which reach the Heavy Lift exemption and `heavy_lift_commercial`), and the FCC Covered List and equipment-authorization rules for drones and their components (they decide which drones can be sold in the US), and sourcing bans. BIS drone export rules **do not apply to DPRO**: it is a Canadian maker, not a US exporter, and the sheet records no US export line, so add no `#DPRO` grade for them. FCC Covered List rules that reach only routers, surveillance cameras or other gear, not drones or drone parts, are `out_of_scope` 0-15 (recorded negative). If the title and excerpt do not show whether the rule reaches drones or drone parts, open the document once before scoring above 39. The ET Docket 21-232 title ("Protecting Against National Security Threats to the Communications Supply Chain ...") alone never shows drone reach: grade on the abstract or body. Airworthiness directives, maintenance and inspection rules, airspace designations, information collections, Privacy Act notices, meetings and other routine FAA documents are `out_of_scope` 0-15 even when they name unmanned aircraft (recorded negative). Example: FAA final rule "Inspection Programs for Single-Engine Turbine-Powered Airplanes and Unmanned Aircraft; and Miscellaneous Maintenance-Related Updates" (Federal Register 2026-11-10, effective 2027-01-11) updates maintenance inspection programs: `out_of_scope`, about 10. Statutory drone sourcing provisions in an NDAA or appropriations act are graded under Defense budget, not here.
- **actors:** FAA, FCC.
- **band:** final rule or order published (in force or with a set effective date): Digest 75-79 (up to 85 for an FAA rule that opens commercial Heavy Lift operations). NPRM or other formal proposal, or a statement of intent by the President or a cabinet member: 70-74. Credible report of a new pending step (a draft rule, a rule sent to or cleared by OIRA), named outlet and named agency: 70. A piece that only repeats a known status (Part 108 at OIRA since 2026-07-10) is a re-report under Copies.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `drv_fedreg_drone_rules` (Federal Register, FCC, FAA and BIS), but the line applies to any source.
- **worked example:** FCC rule "Protecting Against National Security Threats to the Communications Supply Chain Through the Equipment Authorization Program" (Federal Register 2026-09-11, 91 FR 57798; in force 2026-10-13): no new equipment authorization for any device, drones included, that contains a logic-bearing component made by a firm named on the Covered List (for example Huawei or Hikvision chips or modules). The rule is general, not a drone rule. It does not apply to the location-based Covered List entries (UAS and UAS critical components produced in a foreign country), so it adds nothing for foreign-made drones as such. Headlines must not call it a drone ban. Seen within 3 days of 2026-09-11: about 75, final 75, tag `Program notice`. First seen now, the record is over 21 days old: `late_first_sighting` when no earlier copy was graded, 75 - 15 = final 60; a news copy is `stale` (under 30).

### Presidential drone and airspace actions
- **id:** `presidential_drone_actions` (thesis driver added with these lines).
- **category:** policy.
- **what counts:** an executive order, proclamation or memorandum on drones: drone production and sourcing (including US-made preferences, which may or may not cover Canadian drones), US airspace for drones, and Section 232 actions on drones and drone parts (tariffs or quotas on imported drones reach Draganfly's US sales). An order only on counter-UAS authority or airspace security **does not apply to DPRO** (its counter-UAS work is one development contract through F4 Defense, not a sales line): add no `#DPRO` grade.
- **actors:** the President; a White House fact sheet is a copy of the same action.
- **band:** signed order or proclamation: Digest 75-85 (80+ for a Section 232 action that covers drones from Canada). Statement of intent by the President or a cabinet member: 70-79. Credible report of a draft order, named outlet: 70.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `drv_whitehouse_actions` (whitehouse.gov presidential actions), but the line applies to any source.
- **worked example:** no audit row. Precedent: the executive order "Unleashing American Drone Dominance", signed 2025-06-06, a signed order on US drone policy. Seen within 3 days it would score about 75; it is now `stale`. The Federal Register copy of a presidential document is the same event as the White House item (core 8).

### Defense budget: appropriations, NDAA, reconciliation and CRs
- **id:** `inflection_timing` (existing thesis driver: management tied the inflection slip partly to slow US funding).
- **category:** budget/program.
- **what counts:** US defense budget actions: Defense appropriations bills and acts, the NDAA, reconciliation bills, continuing resolutions (CRs) and the President's budget request. Two kinds count: (a) a bill, act, bill version or line that names, funds, cuts or blocks a drone program (small-UAS, FPV or Drone Dominance procurement), or carries an AUTONOMY LINES block from the official bill text, plus CR anomalies, new-start blocks and a lapse; (b) a topline defense budget move (owner, 2026-11-24: "Toplines should be in the digest"): a committee release or passage, a chamber vote, an enactment, a reconciliation defense total, a full-year CR or the President's request topline, with a dollar figure or a vote, even when it names no drone program. NDAA drone and drone-parts sourcing provisions are graded in this block, not under US drone rules. Only these govinfo bill versions are new stages: IH/IS introduced (for the NDAA, the chairman's bill), RH/RS reported, EH/ES passed a chamber, EAH/EAS amendments between the chambers and ENR enrolled (passed both chambers, not yet signed). Each is graded as an update on the earlier stage (core 8), never a duplicate of it. Any other version code (RDS/RDH received, RFS/RFH referred, PCS/PCH placed on calendar, RHR/RSR/EHR/ESR/IHR/ISR reprints, CPH/CPS, ATH/ATS, PP public print, sponsor changes, held at desk) repeats a stage already graded: `duplicate` of that stage's item, or under 40 when nothing was graded; if its AUTONOMY LINES totals differ from the earlier stage's, it is an update on those amounts. A second copy of the same version is a duplicate. Stages are matched by act and fiscal year, not by bill number: an NDAA or appropriations act often moves from the House bill to a Senate bill, and the final text can ride on a different vehicle bill. Deadline, shutdown or plan talk with no vote, release or new figure, and NDAA items that move no stage and no money (hearing notices, amendment filings, schedules), are `out_of_scope` 0-15 (context only: no calendar card or floor). DPRO is a Canadian issuer: US budget moves reach it only through its US sales (Flex FPV, Heavy Lift and Commander 3XL to DoW units, and Draganfly Defense USA since 2026-10-12), a small part of a C$8.19M revenue base, and management tied the inflection slip partly to slow US funding. So `#DPRO` grades from this block stay at the bottom of each band. An NDAA sourcing provision that limits DoW drones to US-made products is graded here too; `why` states only what the text says about allied or Canadian makers.
- **actors:** Congress (the House and Senate Appropriations and Armed Services Committees and their subcommittees, the Budget Committees for reconciliation, floor votes, conference), the President (request and signature), and the Secretary of War and DoW (requests, CR anomalies).
- **band:** enacted act or line that funds, cuts or blocks a drone program (CR anomalies and new-start blocks naming one included), or an enacted NDAA sourcing provision on drones or drone parts: Digest 75-79. New bill version or stage (committee report, chamber passage, conference text, enrolled bill) that names or funds a drone program or carries autonomy lines, or a dollar figure for a drone program stated by the President, a cabinet member or the Secretary of War: 70-74. Topline defense budget move with a dollar figure or a vote that names no drone program: Digest 70-74, scored 70 for DPRO. An item that fits two kinds takes the higher band. Enacted means signed into law. An ENR version (passed both chambers, not yet signed) takes the version band (70-74; 70 as a topline), never the enacted band. The signing (a White House item, news of the signing or the public law) is the enactment, graded as an update on the ENR (core 8), not a duplicate of it. An introduced version (IH/IS) takes the version band only when it names or funds a drone program or carries autonomy lines; otherwise it is a topline scored 70. Credible report of pending action on any of these (named outlet, and a named committee, chamber or agency, or a named committee chair on the record): 70. Deadline, shutdown or plan talk: `out_of_scope` 0-15. Explainers, op-eds and re-reports: `duplicate` or under 40 (Copies).
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only. For this block the core 9 "sector budgets" exclusion is lifted too, for topline defense budget moves only.
- **sources:** `drv_govinfo_defense_bills` (govinfo bill versions), `drv_house_approps` (House Appropriations releases), `drv_senate_approps_def` (Senate Appropriations releases), `drv_ndaa_action` (NDAA news search), `drv_defense_budget_news` (topline and reconciliation news search) and `drv_defense_cr_drones` (CR news search), but the line applies to any source. Amounts come only from the item and its AUTONOMY LINES block; a request is never an appropriation.
- **worked example:** 2026-11-16, "Senate Appropriations Committee Releases Final Five FY 2027 Funding Bills": Senate Republicans release a Defense bill of about $1.1T (news figure) that folds in reconciliation priorities. A committee release with a topline figure: Digest 70 seen within 3 days (70-74 in the new bill version band if the release or bill text names a small-UAS, FPV or Drone Dominance line). It was missed; first seen 4-21 days late, final 70 (4.5 stops at 70); first seen more than 21 days late, the committee release is an official record: `late_first_sighting`, score minus 15.
  - 2026-11-17: the HASC chair says there is "no chance" the Pentagon gets its full $350B reconciliation request. A named committee chair on pending action, with a figure: credible report, 70, final 70 if first seen within 21 days; after that `stale`.
  - A `drv_govinfo_defense_bills` item for H.R. 3838 RH (FY2026 NDAA, reported in the House 2025-08-19, H. Rept. 119-231) with an AUTONOMY LINES block, for example "Outpost Uncrewed Surveillance System Increase [10,000]" ($10.0M, Other Procurement, Navy, SEC. 4101) and SEC. 1723 (an evaluation of foreign-adversary communications equipment, including UAS, listed as a provision with no amount): a new stage with autonomy lines, about 70 seen within 3 days. Its EH, the Senate's S. 2296 RS and ES, and the final text (enacted as S. 1071, P.L. 119-60, signed 2025-12-18) are new stages of the same FY2026 NDAA, each an update on the earlier stage. This FY2026 NDAA was enacted in 2025; any copy arriving now is `stale`.
  - 2026-10-14: Hegseth says the Pentagon needs $50B for mass drone production. This is a budget item, not DoW drone industrial policy: it is money Congress must appropriate, not a DoW loan, equity stake or production partnership. Graded here as a dollar figure for a drone program stated by the Secretary of War: about 70 seen within 3 days; first seen now it is over 21 days old and not an official record: `stale` (under 30).
  - Breaking Defense, October 2026 (day not verified): the FY2027 CR blocks over 150 new-start programs, including drone lines, until Congress acts (deadline Dec 11): about 75 seen within 3 days; now `stale` (under 30). The next step (a new CR, a drone anomaly, a full-year bill, a lapse) is a new event, graded fresh.
  - A `drv_govinfo_defense_bills` item for an RDS (received in Senate) or PCS (placed on Senate calendar) version with the same AUTONOMY LINES totals as the EH it repeats: `duplicate` of the EH item, or under 40 when nothing was graded (recorded negative).
  - 2026-11-09: Democrats plan to use the NDAA and the December deadline to shrink the defense budget. Plan and deadline talk with no vote, release or figure, and no NDAA stage or money: `out_of_scope`, about 10 (recorded negative).

### DoW drone industrial policy
- **id:** `dow_adoption` (existing thesis driver: US Department of War adoption of Draganfly drones).
- **category:** policy.
- **what counts:** a Department of War industrial-policy action to build up US drone production: production loans or conditional loan commitments (Office of Strategic Capital), DoW equity stakes, and production partnerships or talks that bring in new or non-drone manufacturers (for example the automaker talks). It counts even when the counterparty is a rival, because DoW capital or a production partnership for a rival changes Draganfly's share of DoW small-drone buys. Not covered: ordinary contract awards and task orders; Drone Dominance or Gauntlet results, rounds, selections, phase lists and orders (including planned DDP order pools); SRR awards; and other program awards to a named vendor. These are peer wins, not this line: they keep the sheet's Competitors & read-through rules and get no `#DPRO` grade from these lines. A peer's private financing stays `out_of_scope`. A dollar figure the DoW asks Congress to fund (Hegseth's 2026-10-14 $50B for drone production) is a budget item, graded under Defense budget, not here.
- **actors:** the Department of War: the Secretary of War, the Pentagon, the Army, DIU and the Office of Strategic Capital, acting as lender, investor or production partner.
- **band:** signed production partnership, loan or conditional loan commitment, or equity stake: Digest 75-79. Statement of intent by the Secretary of War or another cabinet member: 70-74. Credible report of pending action (talks, a draft plan, a loan, stake or production partnership not yet signed), named outlet and named agency: 70.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `drv_drone_industrial_policy` (news search), but the line applies to any source.
- **worked example:** 2026-11-24 report (WSJ, found through Bing) that the Pentagon is in talks with GM and Ford to mass-produce military drones: credible report of talks with a named agency, 70, final 70 (4.5 stops at 70). Example headline: "Pentagon in talks with GM and Ford to mass-produce military drones".

## Driver lines (owner:2026-12-15)
On 2026-12-15 the owner approved this line. It lets Department of War drone program pathways count for DPRO when the item does not name Draganfly: news on these named funding programs goes to Coverage for each covered name it affects. The shared rules of "Driver lines (owner:2026-11-24)" above apply to this block as written (overrides, timeliness, thesis lift, copies, published text, other tickers), except that this block's credible-report band is 72 (those items score 72, keep status `reported`, and `why` says "reported"). The "Not covered" list there still keeps peer wins out (Drone Dominance and Gauntlet results, selections and orders to rivals); the program lines and pathways themselves are graded here. Congressional bills and acts and the President's budget request stay under "Defense budget" above; this block covers the Department of War's own announcements, solicitations, memos and program budget figures. When both blocks cover an item, use the higher band.

### DoW drone program pathways
- **id:** `dow_program_pathways` (thesis driver added with these lines).
- **category:** budget/program.
- **what counts:** a Department of War announcement, solicitation, memo, budget figure or credible report that creates, funds, restructures or opens a competition in a named drone or counter-drone program: Drone Dominance product lines and pathways (short-range strike, mid-range strike, long-range strike, low-cost ISR, drone boats, underwater drones, ground drones, counter-unmanned systems), Project Agincourt, the Autonomous Warfare Command (AUTOWARCOM) and Defense Autonomous Warfare Group (DAWG), Replicator, and counter-UAS program funding. These are new sources of capital for the product lines the company sells (owner, 2026-12-15). Product-line fit for DPRO: short-range strike and FPV (Flex FPV) and low-cost ISR, for its US Department of War units. Draganfly sells to US Department of War units and moved its revenue inflection to Q2-Q3 2027 citing slow US funding; its main thesis is Canadian, so these US items sit at the low end of the band. A line DPRO does not sell (mid-range strike, long-range strike, counter-unmanned systems, drone boats, underwater drones, ground drones), in an item that names no line it does sell, is out of scope for DPRO: no `#DPRO` grade. Not covered (no `#DPRO` grade from this block; the rules above apply): results, selections, phase lists and orders naming rivals only (peer wins), peer financings, and program awards to a named vendor.
- **actors:** the Department of War: the Secretary of War, the Pentagon, DIU, the Drone Dominance program, the Autonomous Warfare Command and the Defense Autonomous Warfare Group. A war.gov release or memo is the official record.
- **band:** announcement or official record that funds or opens a product line or competition DPRO's products fit, with a dollar figure: Digest 80-89 (85+ when that line's own figure is $1B or more). The same without a dollar figure, or a program-structure change (a new command, a new pathway) with no product-line fit stated: 75-79. The 75-79 structure band is for items that name no specific product line (a new command or group, a program-wide restructuring); a new pathway or line DPRO does not sell stays `out_of_scope`, with no `#DPRO`. Credible report of pending action (named outlet and named agency): 72. A line DPRO does not sell, in an item with no line it does sell: `out_of_scope`, no `#DPRO`.
- **Orders for Project Agincourt or the Autonomous Warfare Command (core 4.2.7):** an official order, memo or directive of the President or the Department of War that creates, directs, funds or sets binding milestones for either one, the White House's or the Department's own release on it, or the first credible report of it, scores 90 or more for DPRO with `floor:autonomy_order`, whenever DPRO is in the item's `affects` or the row is DPRO's. The bands and the product-line fit above, the "Presidential drone and airspace actions" block, "never above 89" and the timeliness rule do not hold such an order lower. The shared Copies rule and the copies line under **sources** do not apply to it: it is a `duplicate` only of a copy graded 90 or more, as core 4.2.7 says. A speech, event, interview, opinion, progress story or repeat is not an order and keeps the bands above.
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. Core 4.1 status effects are lifted for the credible-report band only.
- **sources:** `pn_breakingdefense`, `pn_defensescoop`, `pn_defensenews_unmanned`, `pn_wargov_news` and `pn_wargov_releases` (term-filtered program feeds), but the line applies to any source. These items reach several names at once; grade DPRO by this block, other tickers by their own. Copies: the war.gov release is canonical over trade-press copies of the same announcement; later copies are `duplicate` of the first graded copy (the shared Copies rule).
- **worked example:** 2026-12-15, Breaking Defense: "Hegseth announces 8 Drone Dominance pathways and product lines" (short-range strike $1B, mid-range strike $700M, long-range strike $1.5B, low-cost ISR $360M, drone boats $1.2B, underwater drones $1.4B, ground drones $660M, counter-unmanned systems $4.9B). DPRO's lines are short-range strike ($1B) and low-cost ISR ($360M): a fitting line of $1B or more, at the low end for DPRO, about 85 seen within 3 days; first seen 4-21 days late, 4.5 applies but never below 70, final 70 or more; over 21 days, `stale`. The counter-unmanned line alone gives a `#<TICKER>` grade only to a name that sells counter-unmanned systems.

## Canadian drone lines (owner:2026-12-18)
On 2026-12-18 the owner approved these lines, on the National Defence release of 2026-12-17 "Government of Canada to acquire and test 840 Canadian-made drones for the Canadian Armed Forces": "I would rate this 87 given this is a milestone buy for Canada. The order was not awarded to Draganfly which is key for me to know. I need to stay informed with how Canadian drone competition is developing." They let federal Government of Canada drone procurement and the Canadian drone competition count for DPRO when the item does not name Draganfly. Canada is the main thesis (What the stock trades on, 1): each Canadian drone award shows how the CAF splits its drone money between Draganfly and its rivals, so these items sit higher than the US Driver lines above. The pattern is "Driver lines (owner:2026-11-24)" above.

Shared rules for this block:
- **Overrides:** for items this block covers, and only those (core 12.1): the core 1 out-of-scope rule for peers, competitors, policy and budgets, the core 9 read-through boundary (peer wins and sector budgets included), the core 4.5 deduction below 70, and, for the credible-report band only, the core 4.1 `reported` deduction: those items score 70, keep status `reported`, and `why` says "reported". The "Rival award:" label in Published text below is the one exception to core 9's published-text rule. Everything else in core applies: entity checks and traps, the core 4.1 status labels (an intended award pending security checks is `selected`, with no discount), core 8 freshness and dedupe, and the output contract.
- **Draganfly-named items are never capped here.** An item that names Draganfly or Astiia keeps the Event ladder above (DDI call-ups, option exercises and funded orders of C$0.8M or more are Lead) and the "Canadian defence awards" floor of 75 (Always surface). This block adds one more floor: it never scores below the rung this block gives a rival's award of the same size or kind.
- **Timeliness (core 4.5):** as in "Driver lines (owner:2026-11-24)": 4.5 never takes an item scored in a Digest rung of these lines (70-89) below 70: score 70, not 65. This is sheet text, not a core floor: flag no `floor:` id. Over 21 days at first sighting, core 8 applies unchanged (`stale`, or `late_first_sighting` for an official record). Rungs below 70 take the full deduction.
- **Thesis lift (core 4.4):** for an item that does not name Draganfly or Astiia, the rungs below already include it. List `canada_drone_competition` in `thesis_drivers_hit` (and `ddi_callups` for a DDI item), but add no +5-15 and no rung on top; core 4.3 novelty does not stack either. Such an item never scores above its rung, and never above 89. An item that names Draganfly or Astiia keeps core 4.3 and 4.4 as before.
- **Open items:** a rival's award resolves `canada_rfps` only when the item says Draganfly bid in that competition; a rival's call-up never resolves `ddi_callup`.
- **Copies:** for an award to a rival, the Government of Canada record (a canada.ca or pm.gc.ca release, a CanadaBuys award notice) is canonical over the winner's release and press of the same award; when Draganfly is the winner, core 8's order holds (its own release first). Once one copy is graded, later copies are `duplicate` of it; the same award restated in another currency is a duplicate. When no copy has been graded (the government record was not collected), the first copy seen, the winner's release or press, takes the rung (core 8: use the best copy, never reject both). Explainers, op-eds and recaps that add no fact are `duplicate`, or under 40 when nothing was graded before. A copy that adds a fact (a value, units, a term, a named unit) is an update on that fact. A notice that an announcement is coming is its own item (under 40), and the announcement is graded fresh, never as its duplicate.
- **Published text:** facts only (core 9). One owner-marked exception: the label below. Name the winner, the buyer, the value and the units. **Rival award label (owner:2026-12-18: whether Draganfly won is the point of the item):** when the item reports an award, contract, call-up or option exercise for air drones of a kind Draganfly sells (the rungs below that say "rival", and a DDI award round that does not name Draganfly), and neither Draganfly nor Astiia is among the named winners, start `why` with "Rival award:" so the reader sees at once that this award went to another vendor. Any vendor counts, listed in Competitors & read-through or not. No label when Draganfly or Astiia is among the winners (the 2026-09-10 round), on awards only for categories Draganfly does not sell (larger air systems, marine, ground, counter-drone: `why` states the category), on items that are not awards (tenders, programs, budgets, advisories), on a `duplicate` grade, or on an Auxiliary grade taken through aux-lines (auxiliary.md section 8 governs its `why`). The label is not the stage: the words after it give the literal stage (core 4.1: "intended award", "reported"), and the label counts toward the 25 words. Never write Draganfly, DPRO or Astiia unless the item names them. When the item itself says Draganfly bid and was not selected, say so; never list any other losing bidder. Tag a canada.ca or pm.gc.ca release `Program notice`, a CanadaBuys award notice `Contract notice`, a rival's own release `Press release` and a media article `News`.
- **Not covered:** rivals' financings, results, plant openings and orders from buyers other than the federal government keep the Competitors & read-through rules above and get no `#DPRO` grade from these lines, as do US items (Driver lines above), items with no drone, counter-drone or uncrewed-system content, and Draganfly's own "positioned to support" releases (Noise patterns, under 30).

### Canadian drone procurement and competition
- **id:** `canada_drone_competition` (thesis driver added with these lines).
- **category:** budget/program.
- **what counts:** a federal Government of Canada action on drones, counter-drone or uncrewed systems, whoever the vendor (Canadian or foreign): an award, contract, call-up or option exercise; a Defence Drone Initiative (DDI) Marketplace award round or supplier list; a solicitation, tender, challenge or call for proposals; a program launch or restructuring, an innovation hub, a strategy or a budget line; a Canada-Ukraine drone production arrangement. Also a rival's own release or press on its Canadian government drone award (the Canadian drone rivals and Volatus in Competitors & read-through above). Air drones of the kinds Draganfly sells: small multirotor ISR, FPV and tactical ISR drones (Astiia, Apex, Commander 3XL, Flex FPV) and heavy-lift cargo drones. Draganfly sells no marine surface or underwater drones and no ground vehicles, and its counter-UAS work is one US development contract, not a sales line, so items only about those categories sit lower.
- **actors:** National Defence and the Canadian Armed Forces (Army, Navy, Air Force, Canadian Joint Forces Command), the Defence Investment Agency, Innovative Solutions Canada (ISED), IDEaS and the Army's MINERVA initiative, Public Services and Procurement Canada (CanadaBuys), the Prime Minister and the Minister of National Defence, and other federal buyers (Coast Guard, RCMP, Fisheries and Oceans).
- **band:** scores for a first sighting within 3 days. An item that fits two rungs takes the higher.
  - Award or call-up to a rival for air drones of a kind Draganfly sells that the government calls a first, the largest or a program milestone, or that is worth C$5M or more firm, or covers 500 or more firm drones (option quantities, ceilings and "up to" pool totals do not count toward these two lines): Digest 85-89 (87 for the worked example below; 89 at C$25M or more firm).
  - A rival's DDI or Low-Cost Tactical ISR UAS award, call-up or option exercise below that line, or a DDI award round that names several suppliers but not Draganfly: 80-84.
  - Program launch or restructuring, or a budget line with a dollar figure, that funds air drones: 75-79 (79 when the figure is C$1B or more).
  - Other award to a rival for air drones of a kind Draganfly sells, from C$250K (the sheet's meaningful line): 75-79 (79 near C$5M; 75 with no value but a named CAF unit or program; 70 with neither).
  - Award for larger air systems Draganfly does not sell (Class-2 or larger ship-based or fixed-wing UAS), or a Canada-Ukraine drone production arrangement naming a Canadian maker: 70-74.
  - Solicitation, tender, challenge or call for proposals for air drones, an innovation hub or R&D award with no drone buy, or a strategy or budget earmark naming drones or uncrewed systems: 70-74. A supplier list or qualification step with no award: 70.
  - Credible report of a pending Canadian award or program step (named outlet and named department): 70.
  - Award, program or tender only for categories Draganfly does not sell (marine surface or underwater drones, ground vehicles, counter-drone detection or interceptors): Borderline 55-65 (65 at C$10M or more), and `why` states the category literally. These sit below the air-drone rungs because Draganfly sells air drones only.
  - A rival's award under C$250K, or for services only (training, maintenance): 45-55.
  - Notice that a minister will announce something, a media advisory or an event notice (demonstration days, trial flights) with no recipient or amount: under 40 (25-35), and never a floor for an Auxiliary grade.
  - An item that names Draganfly or Astiia: the Event ladder and its floors, never below the rung above for a rival's award of the same size or kind (a milestone buy naming Draganfly scores at least 87; a DDI award round naming it is Lead, as the Event ladder says).
- **overrides:** core 1, core 9 and core 4.5 below 70, as in the shared rules. The core 4.1 `reported` deduction is lifted for the credible-report rung only.
- **sources:** `canada_dnd_drones` (National Defence news feed on canada.ca, title-filtered), the other Government of Canada feeds (`canadabuys_awards` and `canadabuys_tenders`, CanadaBuys award and tender notices; `canada_ised_drones`, `canada_pspc_drones` and `canada_dia_drones`, department news; `canada_maple_drones`, Maple Leaf stories; `canada_ideas_drones`, IDEaS opportunities) and the rival feeds (`volatus`, `avss`, `fpdynamics`, `objexis`, `beonyx`, `dominion_dynamics`, `northvector`), but the line applies to any source graded under DPRO or through aux-lines. As an auxiliary.md 6a floor, use the score this ladder gives the item, not the rung's low end.
  - CanadaBuys rows ("CanadaBuys award: supplier · value · what · end user", the notice's fields in the text): an award, or a contract against a supply arrangement (a call-up), takes the award rungs above by supplier, value and kind; the value shown is the notice's total contract value, read as firm unless the notice text says part of it is options. A supply arrangement with no contract value (the row says "supply arrangement") takes the rung for a supplier list or qualification step with no award, not an award rung, also under a DDI solicitation; one naming Draganfly or Astiia keeps the Event ladder and its floors. A tender ("CanadaBuys tender: ...") takes the solicitation or tender rung. An amendment ("CanadaBuys award (amendment N)") that adds a value, units or an option exercise is an update on that fact (Copies above).
- **worked example:** 2026-12-17, National Defence: "Government of Canada to acquire and test 840 Canadian-made drones for the Canadian Armed Forces": C$7.6M in contracts through Innovative Solutions Canada to Aerial Vehicle Safety Solutions (AVSS, Fredericton) for 840 FPV drones and its "Flying Beehive" carrier, described as the largest drone purchase for CAF testing; separate from DDI. A milestone buy to a rival, seen the same day: 87, tag `Program notice`. Example headline: "AVSS wins C$7.6M for 840 FPV drones for Canadian Armed Forces testing". AVSS's own release or press of the same buy: `duplicate`. Example `why`: "Rival award: National Defence contracts AVSS for 840 FPV drones, C$7.6M through Innovative Solutions Canada; described as largest drone purchase for CAF testing."
  - 2026-12-16, "Minister McGuinty to announce investment in Canadian drone innovation": a media advisory with no recipient or amount, about 30. The 12-17 release is not its duplicate.
  - 2026-09-10, Prime Minister's release: intended DDI awards to six suppliers, pending foreign-ownership checks, up to C$50M: UAS from AVSS, Volatus, Draganfly (Astiia) and Objexis AI, ground vehicles from Twenty20 Insight and Beonyx. It names Draganfly: the Event ladder (Lead), status `selected`. The same round naming only rivals would score 80-84.
  - 2026-09-10, Volatus release: five-year Low-Cost Tactical ISR UAS contract, 100 firm systems and options for up to 4,900: a rival's DDI award, about 82, tag `Press release`.
  - 2026-11-17, Robotics Centre (Ottawa): C$4.5M for 80 Shuriken drones for the Army's General Purpose UAS program for Light Forces: about 78.
  - 2026-11-05, Budget 2026: C$2.3B over five years for DDI (outlets differ on how much is new money; use the item's own figure): about 79.
  - 2026-10-29, Army call for proposals for general-purpose drones (at least 120 platforms, combined ceilings of C$32M): about 72.
  - 2025-08-05, National Defence: about C$39M to MDA Space for two Class-2 ship-based UAS for the Navy, plus about C$27M of in-service support: a larger air system, about 74 seen within 3 days; now `stale`.
  - 2026-12-04, National Defence: C$17M to Dominion Dynamics for a remote marine mine-hunting drone for the Navy: a category Draganfly does not sell, C$10M or more: 65, and `why` says "marine mine-hunting drone".

## Source coverage gaps
- **Nasdaq press feed `draganfly`:** it runs with `config.maxItems:1` per poll (covered lane, 8-minute cadence under `priority.js`), so two releases between polls can drop one.
  - Backstop: the company newsroom (https://draganfly.com/news/, paginated /news/page/N/).
  - Before 2026-09-01 the source returned only template posts, so releases from 2026-07-09 to 2026-08-31 never reached the feed. These include the SRLEEA release of 2026-07-27, the call notice of 2026-08-07 and the Q2 results.
- **edgar_dpro form coverage:** it stores 6-K titles only. The two SUPPL filings of 2026-09-28 do not appear in items. Ingest SUPPL, F-10 and 40-F from `https://data.sec.gov/submissions/CIK0001786286.json`, and open 6-K exhibit 99.x to pull figures instead of storing the form title.
- **Canadian government awards:** CanadaBuys award and contract-history notices (https://canadabuys.canada.ca, search "Draganfly") and DND releases on canada.ca. These may name Astiia without Draganfly.
- **SEDAR+ and SEDI:** SEDAR+ carries material change reports and the MD&A. Insider trades are on SEDI (https://www.sedi.ca), not Form 4. None of these are in edgar_dpro.
- **Drone Dominance results:** the program leaderboard at dronedominance.mil (per SSD). The Gauntlet II miss (2026-09-18/25) never reached the feed.
- **US awards:** SAM.gov and USAspending entries for "Draganfly Innovations USA" and "Draganfly Defense USA".

## Grader notes
- **Currency:** results are in C$ (the release omits the symbol), while financings are in US$. Aggregators diverge: EarningsWhispers showed Q3 revenue as $1.46M against the company's C$2.05M. Always label the currency.
- **Release/6-K duplication:** every release has a same-day 6-K mirror. Make the release canonical. The 6-K counts only when it is the financials (99.1/99.2) or offering paperwork.
- **Wording inflation:** the company says "selected", "exclusive", "strategic" and "milestone" for frameworks and MOUs. Write the stage literally ("framework", "selected", "qualified").
  - "Up to 5,000" is an option ceiling with 100 firm units, in a program where Volatus also won.
  - The "defense sales" release of 2026-10-27 gave no values or units.
- **Promotional and related-party framing:** "positioned to support" releases are claims, not news. The UMAC deal is a covered-to-covered strategic deal; score it for both covered names.
- **Small base:** a single six-figure order is meaningful and C$0.8M or more is lead. Do not discount for missing values when units or a new agency are named.
- **Stale facts to correct in old profiles:**
  - Draganfly Defense USA is now a subsidiary, not a division.
  - The Gauntlet II outcome is a miss.
  - Q2's C$2.66M was the best quarter; Q3 was C$2.05M.
  - The DDI contract is not exclusive to Draganfly.
