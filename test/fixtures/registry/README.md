Synthetic registry inputs for test/registry-*.test.js (phase 4 registry core).

- public/: a stand-in for this repo's rubric and catalog files (sheets, peers, key accounts,
  rivals, covered.json, aux-sources.json), read by scripts/registry-bundle.mjs with --root.
- nm/: a stand-in news-monitor tree (register tables, traps, FPDS UEIs, Legistar clients,
  watch sets), read with --nm. The tests copy it into a temporary git checkout.

Every name, ticker, id and hash here is made up (TST, TS2, TSTX, Tstco ..., TESTUEI0000n).
