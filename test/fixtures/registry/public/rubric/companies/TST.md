---
name: Tstco Innovation, Inc.
ticker: TST
filer: domestic (10-K, 10-Q, 8-K); CIK 1010101
terms: [Tstco, "Tst Auto", Tstrike, TstScope, Tstatlas, Tstway]
aliases:
  - "Tstco Innovation"
  - {term: "Tstway", guard: "needs a Tstco context"}
aliases_need_context:
  - {term: "Tstrike", rule: "only with a Tstco context"}
  - Tstatlas
match_traps:
  - {term: "Tstco Flight Sciences", verdict: off_entity}
  - {term: "Tstatlas", reject: ["Tstatlas Air", "Tstatlas Copco / Tstatlas Cargo", "Tstbig Robotics Tstatlas"]}
  - {term: "Tstfund", reject: ["TSTX Tstfund Holdings"]}
  - {term: "Tstprod|Tstprod Two|Tstprod Three", rule: "needs a Tstco context"}
  - {term: "Tstguard Systems", requires: "Tstco", reject: ["Tstguard Systems Ltd"]}
  - {term: "Tstco Partners", reject: ["Tstco Partners: Synthetic Fund"]}
traps:
  - "Tstco annual report"
  - {term: "Tstother Robotics", owner: "Tstother"}
---
# TST (synthetic)
