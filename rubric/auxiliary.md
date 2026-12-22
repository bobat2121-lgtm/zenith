# Auxiliary rubric: outside-company news grader

Version 1.11, 2026-12-22 (section 3 "New defense challenges", owner:2026-12-22: a challenge, prize competition or solicitation newly opened by a defense innovation or prize office scores at least 60, and at least 70 when it concerns unmanned, uncrewed or autonomous systems, their counters, or the software or AI that runs them, flag `floor:new_challenge`; section 5 counts one floor per opening, whatever the source; and section 3 "Unmanned-system awards" counts the winner of a government prize challenge for the software, autonomy or AI that runs unmanned systems; raise-only, no item scores lower than under version 1.10). Version 1.10, 2026-12-18 (section 3 "Unmanned-system awards", owner:2026-12-18: a government or military award for an unmanned, uncrewed or autonomous system or its counter scores at least the rung of a ladder on the award's size against the winner's revenue, capped at 89, or on its dollar value when the winner's size is unknown, flag `floor:unmanned_award`; section 5 keeps the war.gov digest and a war.gov paragraph row from swallowing each other; section 1 grades a war.gov paragraph row picked for its subject `off_topic` when the award is for no such system and names no tracked company; raise-only, no item scores lower than under version 1.9). Version 1.9, 2026-12-14 (section 1: D-Fend Solutions items take the entity Motorola Solutions and its peers.md entry, and score the higher of that grading and a grading as D-Fend itself; a peers.md owner band is a floor, never a cap: an event this ladder scores above the band keeps the ladder's score; a peers.md owner band with its own timeliness rule replaces the section 5 age deduction as it says; section 6a keeps a ticker's direction from the entity's Reads through to line; raise-only, no item scores lower than under version 1.8). Version 1.8, 2026-12-10 (a peers.md Matters clause may carry its own owner-dated band, which then is the floor instead of 70; raise-only, no item scores lower than under version 1.7). Version 1.7, 2026-12-10 (Coverage-subject items moved off the Coverage page: the claim says whether a Coverage copy exists; flag `names:<T>` for a covered company named in full in the body as a party; section 6a applies the covered companies' sheet lines as raise-only floors, flag `sheet_line:<T>`; section 5 takes core's late-record rule, flag `late_first_sighting`; section 1 names the parent of an outlet, program or subsidiary item; raise-only, no item scores lower than under version 1.6). Version 1.6, 2026-12-07 (adds own merits, section 3 "Own merits": an item scores the higher of its importance to the coverage, as before, and its materiality to the company itself against its own size, which alone reaches at most Digest; raise-only, no item scores lower than under version 1.5). Version 1.5, 2026-12-02 (added the ten AI Applications names to the covered list with their collisions, software authorizations and incidents on the ladder, and four platform companies and three model labs to the big-company list, which never lowers Physical AI news). Version 1.4, 2026-11-24, added the optional relations (section 8) and their optional `about`. Read once per run, in the auxiliary pass (grader/GRADER.md). It applies only to items claimed with `aux-claim`; core.md and the company sheets do not apply to them except where this file cites them. The analyst reads these grades on the Auxiliary Names page: a short, quick view of the outside news that matters.

**The test:** would someone who follows this outside company (or program) want to know about this event today? Score how much the event matters **to that company or program itself**, not to a covered ticker. **The score is the higher of two readings** (owner:2026-12-07, section 3 "Own merits"): **(a) importance to the coverage**, the full grade sections 3-5 gave before version 1.6, ladder included, whether or not the event touches a covered name (the peers.md Matters and Usually noise lines and the big-company rule are where it weighs the coverage); and **(b) own merits**, how material the event is for the company itself, judged against its own size. Own merits alone reach at most 89 (Digest); Lead still needs (a). Raise-only: no item scores lower than (a). Read-through to covered tickers is a side note (section 6) and never moves the score. **Bad news ranks like good news of the same size**: a lost contract, failed test, recall, layoff, down round or shutdown ranks like the matching win.

## 1. Entity and scope

Auxiliary items come from news-monitor sources outside the covered lane: public and private companies, subsidiaries of larger groups, government programs and contract feeds (DIU, NGA, war.gov contracts), and industry media. Each claimed item shows the entity its source routes to (`entity=`) and a status (`public`, `private`, `program`, `media`, `unknown`). The routed entity is a hint, never the answer.

- **entity:** the outside company or program the item is mainly about, by its canonical short name: "Anduril", "AeroVironment", "Waymo", "Shield AI". No legal suffix, ticker or "(private)". Where peers.md has a heading for the company, use that name without the parenthesis. Keep one spelling per company across the run.
- **Program and media sources:** the entity is the company the item is about (a war.gov contract paragraph awarding Anduril → "Anduril"). If several companies are named, take the one the item is mainly about (the largest award, else the first named). If no company is named, the entity is the program or agency ("DIU", "NGA", "Army SRR"). If no company or program is named (a media piece on policy), use the routed `entity=` name from the claim, e.g. "Industry media": the entity is never empty.
- **Name the actor.** For outlet and program feeds (SpaceNews, Via Satellite, DatacenterDynamics, FlightBrief, policy feeds) the entity is the company or agency that acts: SpaceX for its Starmind or FCC items, NVIDIA for its own platform, Google for Suncatcher, DCMA for Blue UAS list changes. For a partner row of a wide-net feed, the entity is the partner (DoorDash, AUMOVIO, BETA Technologies).
- **Subsidiaries are their own entity** (Waymo, Zoox, Wing, Torc Robotics, Boston Dynamics): size the event against the subsidiary, not the parent. A unit sold under the parent's name, or an item from the parent's own source, takes the parent (AEVEX for AEVEX Maritime items). D-Fend Solutions items, from any source (its own press list, a war.gov contract paragraph, media), take the entity "Motorola Solutions": its peers.md entry carries D-Fend's Matters lines, band and Reads through to line (owner:2026-12-14). Such an item scores the higher of two gradings: under the Motorola Solutions entry (its Matters lines and band, the big-company rule), and as D-Fend, its own entity sized against itself (the ladder, as for a company with no peers.md entry, and its own merits), as before version 1.9 (a D-Fend CEO change, layoff or site closure keeps the score it had then). Either way the entity written is "Motorola Solutions" and `reads_through` comes from its line.
- **Covered names belong on the Coverage page.** If the item is mainly about a covered company, its subsidiary, brand or product, grade it `score: null`, `band: "covered"`, `reason:covered_name`, `covered_ticker: "<TICKER>"`, and `entity` the covered company's name. The covered universe (core.md section 1): RCAT Red Cat (Teal Drones, Blue Ops, FlightWave) · UMAC Unusual Machines (Fat Shark, Rotor Riot) · DPRO Draganfly · SPAI Safe Pro · ONDS Ondas (American Robotics, Airobotics, Sentrycs, DZYNE, Roboteam) · AXON Axon Enterprise (TASER, Dedrone, Fusus, Prepared) · KDK Kodiak AI · AUR Aurora · SERV Serve Robotics (Diligent Robotics, Vayu Robotics) · AGLT Agility Robotics · PL Planet Labs · SATL Satellogic · EVLV Evolv · XTRAF Xtract One · SYM Symbotic · PDYN Palladyne AI (Sarcos) · MRLN Merlin (Merlin Labs) · SRFM Surf Air Mobility · GRRR Gorilla Technology · MBAI MBody AI · PUSA Powerus · BOT RoboStrategy · MSTR Strategy (MicroStrategy) · ASST Strive · AI C3.ai · BBAI BigBear.ai (Ask Sage, Pangiam) · CXDO Crexendo · FIVN Five9 (Level AI) · MCHX Marchex · NICE NiCE (Cognigy, Actimize) · PLTR Palantir Technologies · RZLV Rezolve Ai · SOUN SoundHound AI (Amelia, LivePerson) · TWLO Twilio (SendGrid).
- **Coverage-subject items.** A claimed item with a `COVERAGE_SUBJECT affects=<TICKERS>` line comes from a feed built for those covered companies: a co-mention search (aglt_rel, kdk_rel), an FPDS or war.gov contract feed, Drone Dominance, a customer's or rival's news filtered for a covered name. The claim says whether a Coverage copy exists (`coverage_copy=shown` or `coverage_copy=none`; a line without it is shown on the Coverage page). Grade it here only when it is mainly about an **outside** company or program: `entity` is that real company ("GXO" in an Agility co-mention, "Anduril" in a Drone Dominance post, the awardee of an FPDS notice), never the routed feed name ("Agility Robotics partner mentions", "FPDS contracts"), and the score is materiality to it, as for any item. When it is mainly about a covered company (usually one of the `affects` tickers): `score: null`, `band: "covered"`, `reason:covered_name`, `covered_ticker` that company's ticker, `entity` its name; it stays off the Auxiliary Names page because the Coverage page has it (with `coverage_copy=none`, Zenith moves it to that company's Coverage page). Use the routed name only when the item names no company or program at all, and then grade it `off_topic`.
- **`names:<T>`** (at most 3, never on a duplicate): the item stays graded for its outside entity, and its body names covered company T by its full company or brand name as a party to the event (the counterparty of a contract, a joint launch or a deal). Zenith then also puts the item on T's Coverage page when it has no Coverage copy. A covered company in a list of several organizations is not a party: no flag. A `BODY NAMES` line in the claim lists covered names found in the text; it is a candidate only, judged party vs list.
- A covered company named only as one of several partners, customers or rivals does not make the item covered: grade the outside entity and record the link in `reads_through`. Watch collisions (core.md section 1): Axon Vision, Agility Global, the SpaceX Merlin engine, "strategy" the word, and Strive the word are not covered companies; nor are "AI" the word, NICE the UK health body or Nice the city, Big Bear Lake, "resolve", Palantir.net, Apache Maven or Maven Clinic, Flex Ltd, and Smartpay Holdings.
- **Off topic:** no company or program event at all: sector commentary, policy explainers, market sizing, listicles, a page that is not news, or a namesake of the routed entity. 0-15, `reason:off_topic`.
- **War.gov paragraph rows picked for their subject** (the title carries `(unmanned systems: <term>)`): the reader picked the paragraph for a word, not a company. When the award is not for an unmanned, uncrewed or autonomous system or its counter (section 3, "Unmanned-system awards") and the paragraph names no covered company, sheet subsidiary or company with a peers.md entry, grade it 0-15, `reason:off_topic`, entity the winner. A word in an unrelated sense (an autonomous region, a remotely operated weapon station, an unmanned weather station, "manned and unmanned aircraft" in a general support contract with no unmanned system named) does not make the award one. When it is such an award, grade the winner as section 3 says.

## 2. Score scale and bands

Integer 0-100, the same scale and bands as core.md section 2.

| Score | Band | Meaning on the Auxiliary Names page |
|---|---|---|
| 90-100 | **Lead** | A defining event for the company or program |
| 70-89 | **Digest** | Material: worth knowing this week |
| 40-69 | **Borderline** | True, on-entity, small |
| 0-39 | **Reject** | Not news for this company; hidden |

0-9 = data problem (wrong entity, not an item, undated backfill). 10-39 = correct but immaterial. Duplicates and covered names get `score: null`. Grade absolutely: the number of items in a run never changes a score. When a fresh, on-entity item sits between two bands, take the higher and lower the confidence.

## 3. Materiality ladder

Pick the highest rung the facts support, then apply section 4. Dollar lines test the total value of the round, contract or award in USD.

| Score | Events |
|---|---|
| **90-100** | IPO: public S-1/F-1 filing, announced confidential submission, pricing, listing, or a SPAC merger agreement or close. Acquisition of or by the company, signed or closed. Financing ≥ $100M (equity, debt or a SPAC PIPE). Contract or program award ≥ $100M. Bankruptcy, shutdown or wind-down. CEO change. A regulatory approval that opens a market (FAA type certificate, Part 135 or 121 certificate, a driverless or commercial AV permit, a BVLOS approval for commercial service). A major safety incident or recall (a fatality, a fleet grounding, a recall of a fleet or a flagship product); for a software, cloud or model company, a major multi-day outage, a confirmed data breach or the withdrawal of a flagship model |
| **70-89** | Financing $20-100M. A valued contract ($10-100M) or a named major customer at any value (a national government or military service, a Fortune 500 company, a major carrier, retailer or OEM). Results with a guidance change. Flagship product launch or commercial deployment (a driverless launch, a new city or market, production start, first deliveries). A strategic partnership with a major that has substance (units, term, value or a concrete integration). Large layoffs (≥ 10% of staff, or a site closure). A notable executive change (CFO, COO, president, CTO, a founder leaving). A material regulatory milestone (a certification stage, a permit expansion, a Blue UAS or FedRAMP listing, a DoD IL5 or IL6 authorization, an NHTSA investigation) |
| **40-69** | Small contracts (under $10M, or no named customer), pilots, product updates, partnerships without scale, demos or tests with news (a first flight, a test result), quarterly results with no guidance change (50-69), financing under $20M |
| **0-39** | Hiring posts, events and webinars, conference appearances, awards and recognition, marketing and customer stories, opinion, blogs and podcasts, recaps of earlier news, stock-move and price-target pieces, routine filings with no event (13G, S-8, resale prospectus, a 6-K or 8-K that adds nothing new) |

- **peers.md overrides this ladder for its company.** Look the entity up in `.zenith/rubric/peers.md` (by grep, never by reading the whole file). An event its **Matters** line names scores at least 70 (Lead when this ladder gives 90+); when that Matters clause carries its own owner-dated band ("owner:<date>: Digest 80-89"), the event scores at least that band's floor and is placed in the band as the clause says (raise-only: the band is a floor, never a cap; an event this ladder scores above the band keeps the ladder's score, and one it places at 90+ stays Lead). When the clause gives the band its own timeliness rule ("with no section 5 age deduction when first seen within 21 days"), that rule replaces section 5's age deduction for the event, as section 6a does for sheet lines. An event its **Usually noise** line names scores 0-39, even when this ladder would place it higher. Read both lines literally: "executive hires" is not a CEO change and "small task orders" is not a $100M award. Events in neither line follow the ladder. A company without an entry follows the ladder. These caps bind reading (a) only: own merits (below) may still raise an event the company itself finds material to 70-89.
- **Big companies.** For a company many times larger than these dollar lines (Tesla, Uber, Walmart, Amazon, Alphabet, Microsoft, Oracle, Salesforce, Meta, OpenAI, Anthropic, xAI, Daimler Truck, Volvo, PACCAR, Motorola Solutions, Larsen & Toubro, Equinix), grade on the ladder only the business its peers.md **Matters** line tracks. Its other news is 0-39 unless it is a company-level Lead event (CEO change, a transformative acquisition) or a guidance change (70-89). This list never lowers Physical AI news: any listed company's robotics, humanoid, autonomy, drone or space programs (Gemini Robotics, a humanoid program, orbital compute), and its AI data-center capacity or GPU-cloud contracts with a named counterparty, follow the ladder even when its Matters line does not name them. The 0-39 cap binds reading (a) only: own merits (below) may still raise other news that is material for the company as a whole to 70-89.
- **Programs** (the entity is a program or agency, no company named): a new program, production decision, cancellation or restructuring ≥ $100M: 90-100. A solicitation, downselect or budget decision of $20-100M, or a rule that changes who can sell (a Blue UAS list change, a final FAA or NHTSA rule): 70-89. RFIs, industry days, small solicitations, exercises with named results: 40-69 (a newly opened defense challenge or solicitation has a floor of 60 or 70, "New defense challenges" below). Event notices, recruiting and recaps: 0-39. Awards go to the winning company as entity; a step that names many companies equally (a multi-vendor pool) is graded under the program.
- **Ceilings:** a single-award ceiling counts at its value (flag `ceiling_only`). A multi-award vehicle shared by many companies counts one rung lower for each awardee (Lead → Digest → Borderline), flag `multi_award`.
- **Results:** score the surprise and the change, not the print. A guidance raise, cut or withdrawal is 70-89; going-concern doubt is 90+.

### Own merits (owner:2026-12-07)

The owner: "Auxiliary names can be graded based on their merits AND relativity of importance to my coverage instead of just relativity."

- **Two readings, keep the higher.** (a) **Importance to the coverage:** this section as written above, every rung of the ladder, with the peers.md override and the big-company rule, then sections 4 and 5. This is the score every item got before version 1.6; never re-score (a) down for lack of a covered link. (b) **Own merits:** is a concrete event (announced, signed, filed, awarded, closed or done) material for the company or program itself, judged against its own size? If so, (b) is 70-89. If not, (b) adds nothing and the item keeps (a). The grade is the higher of (a) and (b).
- **Raise-only.** No auxiliary item scores lower than (a). When (b) is lower than (a), or it is unclear whether the event is material for the company, keep (a).
- **Digest ceiling.** Own merits alone reach at most 89. Lead (90-100) still needs (a): the ladder, the peers.md Matters line or the big-company rule must place the event at 90+.
- **What is material for the company itself.** Judge it against the company's own scale (revenue, market value or last valuation; from the item, or from general knowledge of the company's size when the item does not say). Never write a size figure in `why` that the source does not give. Typical own-merits events:
  - **Results that move the year:** a guidance raise, cut or withdrawal; a beat or miss large enough to change the year's revenue or profit outlook.
  - **Contracts, orders and awards** large against the company: roughly a tenth or more of its annual revenue, or a new customer whose stated order or scope is itself large against the company (a small first order from a new customer or country is not).
  - **M&A:** an acquisition of or by the company, a merger, or the sale or spin-off of a business line, large against its size.
  - **Financing** large against its market value or last valuation (not against its revenue); a down round; a debt default or restructuring.
  - **Top leadership:** CEO, chair, CFO, COO or president change; a founder leaving.
  - **Regulator action that changes its business:** an approval or ban, a consent order, an antitrust ruling, a lost license, a fine large against its size.
  - **Major product launches:** a flagship product or a new line of business for the company as a whole, not an update, feature or regional roll-out.
  - Large layoffs (≥ 10% of staff, or a site closure) and a major safety incident or recall.
- **What stays where it is.** Minor partnerships, marketing and customer stories, awards and recognition, hiring, events and conference appearances, opinion, recaps, stock-move pieces and routine filings get nothing from (b): they keep (a) and their `noise` or `promotional` reason. Neither do media analysis or framing pieces ("pivots to", "bets on", "shifts focus") that report no new concrete event. Routine business for a company of its size (a bond issue or refinancing by a large, established issuer, a contract a small share of its revenue, a product update) gets nothing from (b) either; whatever (a) gave it stands.
- **Both readings obey the same limits.** Section 4 (stage and certainty: "plans" cap 39, `reported` -10 and cap 85, MOU one rung lower), section 5 (freshness, duplicates), section 7 (`insufficient_evidence` for a title that cannot place the event) and the `off_topic` and `covered_name` rules apply to (b) as to (a).
- **Recording it.** A grade that (b) decides takes `reason:material` and may add the extra flag `own_merits`; `why` states the event and its literal stage as usual.

| Item (synthetic companies) | (a) coverage | (b) own merits | Grade |
|---|---|---|---|
| Corvane Space, a supplier with about $300M yearly revenue whose peers.md Usually noise line names space-agency hardware orders, wins a $40M space-agency contract | 35, Usually noise | About an eighth of its revenue: 80 | 80 `material`, `own_merits` |
| Corvane Space wins a $150M space-agency contract | 35, Usually noise | Ladder 90+, capped: 89 | 89 `material`, `own_merits`; not Lead, since (a) does not reach 90 |
| Tessaline Motors, a big company tracked only for its robotaxi unit, names a new CFO | 25, big-company rule | Top leadership: 72 | 72 `material`, `own_merits` |
| Norvale Retail, a big company tracked only for its warehouse robots, agrees to buy a rival chain for about a tenth of its market value | 30, big-company rule | M&A large against its size, signed: 78 | 78 `material`, `own_merits` |
| Halvard Cloud, a big company, prices bonds worth a few percent of its market value; separately it wins an industry award | 15 `noise`; 12 `promotional` | Routine for its size; recognition: nothing | 15 `noise`; 12 `promotional`, unchanged |

### Unmanned-system awards (owner:2026-12-18, raise-only)

- **Applies to:** a confirmed award, order, option exercise, modification or winner-naming selection from a government or military customer for an unmanned, uncrewed or autonomous system or its counter. Any source counts: a war.gov contract paragraph, an FPDS record, a DVIDS story, the company's own release. The systems:
  - UAS, UAV and drones, loitering munitions and target drones included;
  - UGVs and robotic or autonomous ground vehicles;
  - UUVs, USVs and unmanned maritime systems;
  - collaborative or autonomous combat aircraft;
  - counter-UAS sensors, effectors and interceptors, and high-power microwave or laser systems when the award states a counter-drone use;
  - their autonomy software, payloads, ground control, production, sustainment and spares, when the award names the system.
- **Prize-challenge wins (owner:2026-12-22, raise-only):** a named winner of a government prize challenge or prize competition for one of these systems, or for the software, autonomy or AI that runs them (swarming, orchestration and control included), has won such an award, also when the announcement states no contract, amount or system name. Each of several equal winners counts, with `multi_award`; an item that names them equally takes the floor too, with the program or the winner it leads with as `entity`. The amount is the winner's own stated prize or contract; a prize pool shared by the winners follows the shared-ceiling line below; with no amount the floor is 65. No awards and recognition line (the 0-39 rung, "What stays where it is", `promotional`, a peers.md Usually noise line) holds such a win below it: write `reason:minor` at 65-69 and `reason:material` from 70. Finalists, and teams that only advance to a next phase or round, get nothing from this line and are graded as before.
- **Who gets it:** the winner, as `entity`. Never a read-through (section 6), and never a commercial customer's order, which stays on the ladder above.
- **The floor.** Flag `floor:unmanned_award`; the score is the higher of the rung below, reading (a) and reading (b). Flag it only when the award is for such a system; the API rejects a flagged grade below 65.
- **Ratio ladder**, r = V ÷ the winner's annual revenue, from the item, peers.md or general knowledge of the company's size. Never write the revenue figure in `why` unless the source gives it.

| r (%) | ≥25 | 10-25 | 3-10 | 1-3 | 0.5-1 | <0.5 |
|---|---|---|---|---|---|---|
| Floor | 89 | 86 | 82 | 76 | 72 | 65 |

- **Winner's size unknown** (a private company no source sizes), by V:

| V | ≥ $250M | $100-250M | $25-100M | $5-25M | $1-5M | < $1M or undisclosed |
|---|---|---|---|---|---|---|
| Floor | 92 | 90 | 82 | 76 | 72 | 65 |

- **The ratio ladder stops at 89**, so the own-merits Digest ceiling stands: Lead still comes from reading (a), the ladder's award of $100M or more or a peers.md Matters line.
- **Amounts.** Obligated or stated action amounts count in full. A modification or option exercise counts its own amount; "cumulative value if all options are exercised" is a ceiling. A single-award ceiling counts at its value, flag `ceiling_only` (the Ceilings line above). A ceiling shared by N awardees counts as ceiling ÷ N when N is stated, else one rung lower; flag `multi_award`. Never below 65.
- **Limits.** The floor never rescues `duplicate`, `stale`, `off_topic` or `covered_name`. A `late_first_sighting` keeps section 5's rule (-15, cap 79). Within 21 days of first sighting, the section 5 age deduction cannot take the score below the rung. The floor overrides, upward only, the 40-69 small-contract rung, the big-company rule and a peers.md Usually noise line.

### New defense challenges (owner:2026-12-22, raise-only)

- **What counts:** a challenge, prize competition or solicitation that a defense innovation or prize office has newly opened to entrants. The offices: DIU, DRPM (its unmanned and robotic and autonomous systems offices), xTech, Drone Dominance, JIATF-401, DARPA, AFWERX, SpaceWERX, SOFWERX, NavalX and like offices of the Department of War and the services. A commercial solutions opening, a call for solutions, a new topic, and a new round, phase or gauntlet that takes entries all count. The office's own page, an official release, or a credible outlet reporting that it is open is enough. **No company needs to be named**: the `entity` is then the office or program ("DIU", "DRPM RAS"), never `off_topic`.
- **The floor.** Flag `floor:new_challenge`: 60; **70** when the challenge concerns unmanned, uncrewed or autonomous systems or their counters (the systems listed under "Unmanned-system awards"), or the software or AI that runs them (autonomy, swarming, orchestration, control of unmanned systems). The score is the higher of the floor, reading (a), reading (b) and any section 6a sheet line: the floor is a minimum, never the default score and never a cap, and a solicitation of $20M or more keeps its higher Programs rung. The API rejects a flagged grade below 60. `reason:material` at 70 or more, `reason:minor` at 60-69; `event_type` `program`.
- **What it overrides, upward only:** the Programs line's small-solicitation rung, the one-rung-lower rule for a vehicle shared by many companies, the big-company rule, a peers.md Usually noise line, the section 4 `reported` deduction, the section 5 age deduction and the section 5 late rules, as "Still open, seen late" says. A small or missing prize amount never holds it below the floor. The section 4 cap for an unsourced or weak outlet stays: that is not an opening.
- **No floor** (the item keeps the score the rest of this rubric gives it): a teaser, save-the-date or plan to hold a challenge; a reminder; a deadline extension; an industry day, webinar or question period; an RFI or sources-sought notice; a recap; a challenge already closed or cancelled when first seen. An item that itself announces the opening keeps the floor even when it also gives event dates or recalls earlier rounds.
- **Open lists.** A row from an office's list of open solicitations may carry the date the list was first seen to show it, because the page gives no posting date. That date is the clock, whatever earlier date the text mentions, as long as the challenge was still open then.
- **Still open, seen late.** A challenge that was still open to entrants when first seen takes the floor however long before that it opened. It is never `stale` for its age alone. When `late_first_sighting` applies, take section 5's -15 and its cap of 79, then never score below the floor (60, or 70 on topic); the API rejects a flagged grade under 60 with that flag too. Still open means that the closing date falls after `first_seen`, that the office's own open list shows it, or that the text says entries are open. If nothing shows that, section 5 grades an old opening as before.
- **Winners are awards:** winners, finalists, selections and prize results never take this floor; the ladder and "Unmanned-system awards" above grade them.
- **Limits.** The floor never rescues `duplicate`, `stale`, `off_topic` or `covered_name`, and it is given once per opening (section 5). A challenge already closed when first seen gets no floor, `late_first_sighting` or not.

## 4. Stage and certainty

State the literal stage in `why`. Never call an MOU an order, a ceiling the obligated value, a selection an award, a valuation the amount raised, or supervised operation driverless.

| Stage | Effect |
|---|---|
| Confirmed: signed, awarded, closed, launched, filed | none |
| Company-reported figure with no official record | none |
| Signed but not closed; planned deployment with a date | 0 to -5 |
| MOU, LOI, framework, unpaid pilot | one rung lower than the binding event |
| Credible outlet citing sources ("in talks", "preparing an IPO") | -10, cap 85; flag `reported` |
| Unsourced or weak outlet | cap 35 |
| Plans, pipeline, TAM, "exploring" | cap 39 |

Official records (filings, award notices, regulator orders) outrank company releases, which outrank press. Syndication adds no certainty.

## 5. Freshness and duplicates

- **The clock is first sighting**, as in core.md section 4.5: the event's age at `first_seen` (`seen_after_days`), never at grading time. Age 0-3 days: no change. 4-21 days: -5 to -10, with the original date in `why`, unless a band that covers the event waives it (a peers.md owner band with its own timeliness rule, section 3; a sheet line, section 6a): then the band's floor holds and `why` still gives the original date. More than 21 days at first sighting, or an undated backfill of old posts: 0-29, `reason:stale` (never for age alone when it is a new defense challenge still open when first seen, section 3).
- **Late official records** (as core.md section 8, Freshness): an item printed with the `GATE: official record first seen late` line is an official record zenith-core admitted late with no archive burst. Score the event as if fresh, then -15, cap 79 (never below the floor of a new defense challenge still open when first seen, section 3), flag `late_first_sighting`, and give the original date in `why`; never `reason:stale` for the lateness alone. `late_first_sighting` is accepted only when the item was first seen more than 21 days after its published date (else add `event_predates_publication` with the event date in `why`).
- **One event, one item.** Before marking a duplicate, run `node grader/zenith.mjs aux-recent "<entity>" 14` and use only item_ids it shows, or ids in the current auxiliary claim. The canonical copy is the company's own release, then an official record, then a wire, then media. Copies: `score: null`, `band: "duplicate"`, `reason:duplicate`, `dup_of: <item_id>` (never the item itself, never a coverage item id).
- A copy that adds a figure, customer, stage, site or date is an update: grade it on the new fact, not as a duplicate. Generic word overlap (drone, autonomy, defense, AI) is never the same event.
- **War.gov digest and paragraph rows.** The day's war.gov digest (source `wargov_contracts`, "Contracts for <date>") and a single-paragraph row of the same day (source `wargov_contracts_matched`) can carry the same award. The paragraph row is a duplicate of the digest only when the digest is graded for the same winner at or above that award's unmanned-system rung (section 3); otherwise grade the paragraph row on its own. The digest is never a duplicate of a paragraph row.
- **New defense challenges: one floor per opening, whatever the source** (section 3). The office's page, an official release, a release feed and a press story can each bring the same opening, under different entities. Before flagging one, run `node grader/zenith.mjs aux-recent floor:new_challenge 60`, which lists every opening already graded with this floor on this page, under any entity, and `node grader/zenith.mjs aux-recent "<office>" 60`, and check the rest of the claim. Look for the same challenge by office, name or project number. When a claim holds several ungraded copies, one takes the floor and the others are its duplicates or updates. A repost, or the same page listed again with a new title, address or closing date, is the same opening and gets no second floor: the rules above grade it as before, a plain copy as a duplicate of the graded opening, a copy with a new fact as an update on that fact. Only when no copy is graded at or above the floor does the first later copy take it, once. A teaser is not the opening: an opening that follows a graded teaser is its own event, never its duplicate.

## 6. Read-through (side note)

`reads_through` lists the covered tickers on the entity's peers.md **Reads through to** line whose link this item touches: the product, program, customer or rivalry that the line names. Use the line's direction for each ticker, written `"+"`, `"-"` or `"±"` (peers.md prints minus as "−"; write an ASCII hyphen). Otherwise from section 6a; else `[]`: always for an entity with no entry or with "none direct", and never from memory. Read-through never raises or lowers the score (section 6a's floors are the one exception), and `why` never mentions it.

### 6a. Covered-company lines (owner:2026-12-08, raise-only)

For a `COVERAGE_SUBJECT` item, run `node grader/zenith.mjs aux-lines <T>` once per run for each ticker in its `affects` and each ticker on the item's entity's peers.md **Reads through to** line. It prints the ticker's sheet lines: the Event ladder, the Customers, programs, agencies & counterparties table, Competitors & read-through, and every owner-marked section (Driver lines and the like). When a printed line covers the event (an owner section, a Competitors bullet, or a key account in the Customers table acting as the sheet's ladder describes), the score is at least that line's band, with the line's own timeliness rule (a band that waives the section 5 deduction waives it here too); a key-account action scores at least the band the sheet's ladder gives it. Take the highest over the tickers, flag `sheet_line:<T>`, and list T in `reads_through` with the line's direction (`±` when it gives none; a ticker the entity's peers.md Reads through to line already lists keeps that line's direction, section 6). Lines that speak of "#T grades" or "core 12.1" are read for their bands only. The item's own merits still apply when higher; these lines never lower a score.

## 7. Sources

Grade from the title and the excerpt the claim shows. `EXCERPT (feed)` is the text the source's feed carried: the release itself for a company source, the article for a media source. Set `read_source: true` when the facts you graded on are in it. `EXCERPT: none` means the feed carried no text; auxiliary pages are never fetched for you, except that a `COVERAGE_SUBJECT` item with `coverage_copy=none` carries the page text Zenith read for its Coverage copy. Open the URL only when the item would be a Lead and the title and excerpt lack the fact that makes it one (the amount, the stage, the role); if it cannot be opened, grade what you have, flag `no_figures` and keep confidence ≤ 0.5. A title that cannot place the event on the ladder even after that: 0-39, `reason:insufficient_evidence`, confidence ≤ 0.4.

## 8. Output contract

One JSON object per claimed item, in a JSON array, nothing else:

```json
[{"item_id":4812,"entity":"AeroVironment","score":91,"band":"lead","event_type":"contract",
  "why":"Army awarded AeroVironment a single-award Switchblade IDIQ, $990M ceiling, five years.",
  "reads_through":[{"ticker":"PDYN","direction":"-"}],"flags":["reason:material","ceiling_only"],
  "confidence":0.85,"read_source":true,"dup_of":null,"covered_ticker":null,
  "headline":"Army awards AeroVironment a Switchblade IDIQ with a $990M ceiling over five years.","tag":"Contract notice"},
 {"item_id":4813,"entity":"AeroVironment","score":null,"band":"duplicate","event_type":"duplicate",
  "why":"Trade-press copy of the Army Switchblade IDIQ release; no new facts.",
  "reads_through":[],"flags":["reason:duplicate"],"confidence":0.9,"read_source":true,"dup_of":4812,"covered_ticker":null,
  "headline":"Army awards AeroVironment a Switchblade IDIQ with a $990M ceiling.","tag":"News"},
 {"item_id":4814,"entity":"Red Cat","score":null,"band":"covered","event_type":"covered",
  "why":"Contract notice for Teal Drones Black Widow systems.",
  "reads_through":[],"flags":["reason:covered_name"],"confidence":0.9,"read_source":true,"dup_of":null,"covered_ticker":"RCAT",
  "headline":"Contract notice for Teal Drones Black Widow systems.","tag":"Contract notice"}]
```

- **item_id:** the id the claim printed. Every claimed item gets exactly one object.
- **entity:** section 1, 1-80 characters, never empty.
- **score:** integer 0-100; null only for `duplicate` and `covered`.
- **band:** `lead` 90-100, `digest` 70-89, `borderline` 40-69, `reject` 0-39, matching the score exactly; `duplicate` or `covered` with a null score.
- **event_type** (≤ 40 characters): `ipo`, `acquisition`, `financing`, `contract`, `program_award`, `program`, `bankruptcy`, `exec_change`, `regulatory`, `safety_incident`, `recall`, `results`, `guidance`, `product`, `deployment`, `partnership`, `pilot`, `layoffs`, `legal`, `filing_other`, `hiring`, `event`, `recognition`, `marketing`, `commentary`, `duplicate`, `covered`.
- **why:** ≤ 25 words (the API stops at 400 characters): what happened, the literal stage, figures with their labels. Facts from the source only; no implications and no covered tickers.
- **reads_through:** section 6, `[]` when none.
- **relations:** optional, `[]` or left out when none: at most 4 counterparties the item itself states, each `{"type": "<type>", "name": "<counterparty>", "evidence": <item_id>}`, with `type` what the counterparty is to `entity`: `acquired`, `acquirer`, `customer`, `partner`, `supplier`, `subsidiary` or `award` (core.md section 10, "Relations"). Never from memory or a sheet; include counterparties that are not the main event; use the company's own name, without "Inc." clauses, roles or descriptions; `evidence` is the item_id you are grading. An entry may add `"about"`: what the counterparty is or does, one plain sentence of at most 160 characters from this item's own title or excerpt only, never from memory (`"UN agency that runs mine-clearance programs"`); leave it out when the item does not say, and a bad one is dropped with a `WARN` line while the relation is kept. Investors are not relations, and a covered company is never one. Relations never change the score. The API drops a bad entry with a `WARN` line and still accepts the grade.
- **flags:** exactly one `reason:` flag, chosen by the table below. Optional extras: `ceiling_only`, `multi_award`, `reported`, `no_figures`, `own_merits` (section 3, "Own merits"), `floor:unmanned_award` (section 3, "Unmanned-system awards"), `floor:new_challenge` (section 3, "New defense challenges"), `names:<T>` (section 1), `sheet_line:<T>` (section 6a), `late_first_sighting` (section 5).
- **confidence:** 0-1, the joint certainty of entity, stage and figures. ≤ 0.5 when `read_source` is false; ≤ 0.6 when the entity or the date is uncertain.
- **read_source:** true only when the facts you graded on are in the excerpt shown or a page you opened.
- **dup_of:** the canonical auxiliary item id for a duplicate, else null.
- **covered_ticker:** the covered ticker for `reason:covered_name`, else null.
- **headline, tag:** below. Both or neither; a bad headline or tag rejects that grade only.

### Headline and tag

Every grade carries a `headline` and a `tag`. The app shows them as the card's title, `<headline> - <tag>`, and keeps the original title in the card's excerpt.

- **headline:** a simple description of what the item highlights: the most important information first, with the figures that matter. One or two short sentences, at most ~110 characters (the API takes 8-140 characters on one line, with no URL). No hype ("soars", "major", "exciting"), no ticker or exchange prefix ("NASDAQ: RCAT"), and no date unless the date is the news (an earnings date, a deadline). Name what a figure measures ("Portfolio NAV", "Q3 revenue", "backlog"), so the headline reads on its own. Every figure must be in the title or the source text; never invent one. Do not repeat the original title: say what it reports.
- **The owner's model headline:** "RoboStrategy, Inc. Updates Net Asset Value as of October 31, 2026" becomes `"headline": "RoboStrategy Portfolio NAV hits $289 million. Up 4.1% in October."`, `"tag": "Press release"`.
- **Filings:** an 8-K/A titled "Agility Robotics, Inc.: 8-K/A filed 2026-11-13" gets a headline saying what the filing reports or amends, taken from the excerpt ("Agility Robotics amends its 8-K: <what the amendment changes>"), and `"tag": "8-K/A"`. A bare "8-K filed" title is never the headline.
- **tag:** for an SEC filing, the SEC form exactly as filed: `8-K`, `8-K/A`, `10-Q`, `10-Q/A`, `10-K`, `10-K/A`, `6-K`, `6-K/A`, `20-F`, `40-F`, `S-1`, `S-1/A`, `S-3`, `S-3/A`, `S-4`, `S-8`, `F-1`, `F-3`, `424B1`-`424B8`, `SC 13D`, `SC 13D/A`, `SC 13G`, `SC 13G/A`, `13F-HR`, `Form 3`, `Form 4`, `Form 5`, `DEF 14A`, `DEFA14A`, `PRE 14A`, `25-NSE`, `NT 10-Q`, `NT 10-K`, `1-U`, `1-K`, `C`, `D`. Otherwise exactly one of: `Press release` (the company's own release), `Presentation` (a deck or investor presentation), `Shareholder letter`, `Event` (an event, webcast or conference notice), `Contract notice` (an award notice: war.gov contracts, FPDS, SAM), `Program notice` (a program office or agency post: DIU, NGA, Drone Dominance), `News` (a media article), `Blog`, `Video`, `Filing` (a filing that is not an SEC form on the list: an exchange, court or foreign regulator filing), `Report` (a research, analyst or government report), `Interview`.
- Name the entity the item is about, as `entity` does, and state its event: "Anduril raises $2.5 billion Series G at a $30.5 billion valuation." A duplicate or `covered_name` grade still carries a headline and tag.


| `reason:` | Use for | Score |
|---|---|---|
| `material` | An event at 70+ | 70-100 |
| `minor` | True, on-entity, small (the 40-69 rung) | 40-69 |
| `noise` | Hiring, recaps, opinion, stock-move pieces, routine filings | 10-39 |
| `promotional` | Awards and recognition (not a prize-challenge win, section 3), events, webinars, conference appearances, sponsorships, marketing, customer stories | 10-25 |
| `stale` | First seen more than 21 days after the event; undated backfill | 0-29 |
| `off_topic` | No company or program event; wrong entity | 0-15 |
| `insufficient_evidence` | The event cannot be placed on the ladder (section 7) | 0-39 |
| `duplicate` | Section 5 | null, band `duplicate`, `dup_of` |
| `covered_name` | Mainly about a covered company (section 1) | null, band `covered`, `covered_ticker` |

## 9. Examples (illustrative)

| Item | Grade | Reason |
|---|---|---|
| Anduril closes a $2.5B round | 95 `material` | Financing ≥ $100M |
| Skydio wins a $40M Army order for X10D | 84 `material` | Valued contract; peers.md Matters (Army SRR/X10D orders) |
| Shield AI CEO steps down | 92 `material` | CEO change |
| May Mobility SPAC merger closes, lists on Nasdaq | 94 `material` | Listing |
| Waymo starts paid driverless rides in a new city | 85 `material` | Commercial deployment; peers.md Matters (new driverless cities) |
| Waymo adds a rider app feature | 20 `noise` | peers.md Usually noise (rider and app features) |
| AeroVironment quarterly results, guidance raised | 82 `material` | Results with a guidance change |
| Einride 6-K with no new facts | 20 `noise` | Routine filing |
| DIU opens a $5M solicitation for a document-translation tool, no company named | 60 `minor`, `floor:new_challenge` | Program entity "DIU"; section 3, "New defense challenges": the floor over the small-solicitation rung |
| DIU opens a prize challenge for drone-swarm control software, no amount and no company named | 70 `material`, `floor:new_challenge` | Program entity "DIU"; the software that runs unmanned systems |
| DIU opens a $50M solicitation for uncrewed boats | 70-89 `material`, `floor:new_challenge` | The Programs rung sets the score; the floor never holds it down to 70 |
| A save-the-date for the next drone challenge; later, the challenge opens | the ladder's score, no floor; then 70 `material`, `floor:new_challenge` | A teaser is not the opening, and the opening is not its duplicate |
| The swarm challenge's page is listed again unchanged under a new address; the opening is graded 70 | null `duplicate` | Section 5: one floor per opening |
| A release feed and a press story each report the swarm challenge, under other entities; the opening is graded 70 | null `duplicate`, both | Section 5: one floor per opening, whatever the source |
| An official notice of a swarm challenge, first seen 30 days after it opened and 20 days before it closes | 70 `material`, `floor:new_challenge`, `late_first_sighting` | Section 5's -15 stops at the floor; already closed when first seen, it would get no floor |
| DIU names Example Aero and two other firms equal winners of its prize challenge for drone-orchestration software, no amount | 65 `minor`, `floor:unmanned_award`, `multi_award` | Section 3, "Unmanned-system awards": a prize-challenge win is an award, not recognition |
| The same office names ten finalists | the ladder's score, no floor | A finalist is not a winner |
| The swarm challenge's closing date is extended | the ladder's score, no floor | An update on the date, not a new opening |
| Zipline named to an innovation list | 12 `promotional` | Recognition |
| Media piece on drone policy naming no company | 10 `off_topic` | No company or program event; entity is the routed name ("Industry media") |
| war.gov paragraph awarding Red Cat's Teal Drones | null `covered_name` | `covered_ticker: "RCAT"` |
| `COVERAGE_SUBJECT affects=AGLT`: GXO expands its Agility Digit fleet to five more sites | entity "GXO", scored on the ladder | Mainly about the outside customer; `reads_through` only from GXO's peers.md line |
| `COVERAGE_SUBJECT affects=RCAT,DPRO,PUSA,UMAC`: Drone Dominance lists Anduril among Phase 2 vendors | entity "Anduril" | The outside company the post is about |
| `COVERAGE_SUBJECT affects=PL`: FPDS award to Planet Labs Federal | null `covered_name` | `covered_ticker: "PL"`; already a Coverage card |
| NVIDIA release announcing a contract with Planet Labs as the counterparty | entity "NVIDIA", scored, flag `names:PL` | Mainly about NVIDIA; Planet Labs is named in full as a party |
| NVIDIA release listing Planet Labs PBC among five organizations exploring a toolkit | entity "NVIDIA", no `names:PL` | A list mention is not a party |
| `COVERAGE_SUBJECT affects=RCAT`: AEVEX wins a DHS order for its Chaser vessel | entity "AEVEX", at least the band of RCAT's competitor line, flag `sheet_line:RCAT` | Section 6a: the sheet's Competitors line covers the event |
| war.gov paragraph `(unmanned systems: unmanned aircraft)`: Example Aero, a maker with about $60M yearly revenue, wins an obligated $9M Army UAS order | 86 `material`, `floor:unmanned_award` | Section 3, ratio ladder: 15% of revenue, 10-25 rung |
| Example Aero wins a $1.2M modification of a counter-UAS interceptor contract | 76 `material`, `floor:unmanned_award` | Ratio ladder: 2% of revenue, 1-3 rung; the modification counts its own amount |
| war.gov paragraph `(unmanned systems: USV)`: Example Marine, a private company no source sizes, wins a $30M Navy USV award | 82 `material`, `floor:unmanned_award` | Section 3, size unknown: $25-100M rung |
| war.gov paragraph `(unmanned systems: autonomous)`: Example Corp wins a $4M facilities contract for an autonomous region's consulate | 8 `off_topic` | No unmanned system and no tracked company (section 1) |
| war.gov digest graded 70 for Example Marine's $30M USV award; the paragraph row of the same award | the paragraph row at 82, not a duplicate | Section 5: the digest is below the rung |
