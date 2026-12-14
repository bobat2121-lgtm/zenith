# Change classes and automatic checks

How a change to Zenith is checked before or after it ships. Everything here reports; nothing blocks a merge or a
deploy by itself. The valve stays wide: no check narrows what reaches the analyst.

## The class of a change

`node scripts/change-class.mjs` reads a diff and names its class. It is advice, not a merge gate. A builder may
raise a class, never lower it.

```
node scripts/change-class.mjs                       # HEAD against its merge base with origin/main
node scripts/change-class.mjs --base <ref> --head . # the working tree
node scripts/change-class.mjs --items recent.json   # also print the routing diff of a MATCH change
node scripts/change-class.mjs --json
```

| Class | Examples | Check | Can block |
|---|---|---|---|
| 0. No grader effect | Portal, app, earnings, ledger, docs, test machinery, code behind an off switch | `npm test`, including the grader byte tests | Only itself |
| 1. Intake | Catalog, routing, dedup, gates, collector; a covered name added with no sheet yet | `npm test`; the valve and intake tiles after deploy | Only itself |
| 2. Raise-only company content | A new name's sheet with its covered-list entry; added sheet lines or terms that hold no cap | Ships at once; the automatic company check after deploy | Nothing |
| 3. Company content that can lower | Edited or deleted sheet lines; removed terms; an added line that caps; a match change that moves recent items away from a name; dropping a covered name that has a sheet | Old-versus-new check on that company before deploy | Only itself |
| 4. Shared scoring rules | `rubric/core.md`, `rubric/peers.md`, scoring wording | Full old-versus-new check before deploy, an automatic re-check after, then the 72-hour watch | Only itself |
| 4b. Grade-check code | `normalizeGrade`, the band and floor code, `worker/src/score-bands.js` | The offline recompute (below) | Only itself |
| 5. Grader-input switch | A switch that changes what the grader reads | Before/after input check on 20-40 recent items, then the 48-hour watch. The switch is the undo | Only that switch |
| 6. Grader mechanics | CLI format, GRADER.md steps that are not about scoring | CLI byte tests, then a 10-item smoke run | Only itself |
| R. Revert | Undo to a version that was live | None before; a mirror check after | Nothing |

**Rules the script applies, so "raise-only" cannot be mislabelled:**

- An added sheet line is class 3, not 2, if it holds a score range whose top is under the For You line (60), a word
  such as cap, at most, ceiling, noise or reject, or a 0-15 style range. Any edited or deleted sheet line is class 3.
- A match change (sheet terms, key accounts) that removes a term, or moves any recent item away from a name, is class
  3. With `--items` the script prints which recent items would newly route to a name and which would leave.
- A change to the covered tickers in `worker/src/covered.json` changes MATCH, and so the rubric version, only for
  names that have a sheet. Adding a name whose sheet arrives in the same change is class 2; adding a name with no sheet
  is class 1; dropping a name that has a sheet is class 3.
- A new name's covered-list entry and its sheet land in one change: one rubric version, one check.

## Automatic checks (`worker/src/compare.js`)

Every new rubric version gets an old-versus-new check on the same cards.

- **When.** Within one cron tick of seeing a newly deployed version (its sealed copy is stored by the Worker) or a newly
  uploaded branch copy (`POST /v1/admin/packs`). The base is the version that was live on the cron's previous pass
  (after a rollback, the version rolled back to); for a branch copy, the live version when it was seen. The first tick after the switch goes on adopts what is there.
- **Scope.** From which stored parts changed: `core` or `peers` reach every golden item (a stratified sample above
  120); a sheet or a MATCH entry reaches the items touching that ticker. Guards, sheet sentinels and targets are
  always in.
- **Back to back.** A version that lands while the previous version's check has not graded a card is tested together
  with it, and split into one check per step only on red.
- **Arms.** Two tests on the same copied items, base and new. Each runs on its own (a grading run is bound to one rubric
  version); which arm goes first is picked at random, and each pair records the hours between its two grades (more
  than 12 is flagged). One card in five is graded twice in each arm.
- **Confirms.** When either version triggers on a card (a miss, a For You or pin crossing, mixed fingerprints, or no
  grade on one side where the other has one) and a version has fewer than two grades of it, a confirm arm re-grades it
  under that version. A red result therefore always has two grades on both versions behind it, or, for R1, two tries
  under the new version that gave no grade.
- **Fingerprints.** Old and new are compared only on grades made under the same grading steps, CLI and model (and the
  same live-news-first state until the noise run clears it). A card with no shared fingerprint is re-graded once; if
  it still has none, it is reported as "mixed instructions" and left out of the rules.

### The verdict

Each check ends **clean**, **worth a look** or **red**. Only red writes an alert. A rule counts a card only when both
versions graded it at least twice. Each card's noise is the larger of 7 points and twice its mean repeat difference.

Red (any one):

- R1: the new version leaves a card ungraded in its arm and again in its confirm arm, where the base graded it.
- R2: a guard's new grades are both above 39 where the base was not.
- R3: a rule's own target item misses under the new version.
- R3b: ladder and holdout misses exceed the base's by more than 2.
- R4: an owner sheet line that held under the base misses by more than its noise.
- R5: anchor misses exceed the larger of 3 and the base's plus 2, or an anchor lands more than 20 points off where it
  did not before.
- R6: more than 3 items move further from their expectation than the paired base, each by more than its noise.
- The For You rule, on every card alike: both new grades fall below the For You line (60) or the pin line (90) where
  the base's were above it, by more than the card's noise.

Worth a look: a pair the new version left ungraded once and has not re-tried (R1), guards above 39 under both versions, mixed instructions,
cards that triggered but could not be confirmed, and pairs graded more than 12 hours apart.

### The noise run

`POST /v1/admin/compare {"action": "noise"}` arms one same-version-against-itself check over every active golden item.
Run it once, and again after a model change. It:

- sets the per-item noise figure from repeated grades (floor 7 points);
- runs every red rule on version-against-itself: the rules are accepted only if that comes out clean and the
  bootstrapped false-red rate is under 1 in 20; otherwise the run is red and the thresholds are widened first;
- measures whether a grade differs when its run graded live news first. Until this difference is within the noise,
  an old-versus-new arm is served only in idle runs (`COMPARE_TAIL`).

### The daily sentinel and the watches

- **Sentinel** (`COMPARE_SENTINEL=on`): about 15 fixed items graded once a UTC day (06:00) on the live version. It alerts
  only on a step beyond the noise on three or more items with the rubric unchanged, naming the old and new model ids.
- **Watches** (`COMPARE_WATCH=on`): the 72-hour watch opens on every change of the live version that touches `core` or
  `peers` (a rollback included), whatever `COMPARE_CHECKS` says and however that version's check ends; the 48-hour watch
  for a grader-input switch opens with `POST /v1/admin/compare {"action": "watch", "change": "NAME=value"}`. Each
  morning (05:30 UTC) every company's For You entries and pins of the last two days are compared with its own previous
  14 days; a watch alerts when one falls more than 2 standard deviations below its mean, and by at least 3 cards, on 2
  days running.

### Switches (Worker secrets)

| Switch | Values | Default | Effect |
|---|---|---|---|
| `COMPARE_CHECKS` | `off`, `dry`, `on` | `off` | `dry` plans each check (scope and items, no tests armed) and advances checks already armed; `on` arms them |
| `COMPARE_SENTINEL` | `off`, `on` | `off` | The daily sentinel |
| `COMPARE_WATCH` | `off`, `on` | `off` | The 48- and 72-hour watches |
| `COMPARE_TAIL` | `auto`, `on`, `off` | `auto` | Whether a check arm may be graded after live news: `auto` follows the newest noise run |

With every switch off the cron step makes no database call. Test grades count toward the replay ceilings
(`REPLAY_DAILY`, `REPLAY_WEEKLY`), so raise those before turning checks on.

### Routes (admin)

- `GET /v1/compare` (`?id=` for one check): checks, noise figures, watches and alerts, as codes and counts.
- `POST /v1/admin/compare`: `{"action": "noise"}`, `{"action": "check", "base": "r-…", "version": "r-…", "targets": [...]}`,
  `{"action": "watch", "change": "NAME=on", "hours": 48}`, `{"action": "abort", "id": "ck-…"}`.

## The offline recompute (class 4b)

Grade-check code cannot run old and new side by side in one Worker, so stored grades are re-checked offline with both
and every changed result is listed. No grader cost.

```
node scripts/regrade-offline.mjs --grades grades.json [--old <ref>] [--new <ref>|.] [--json]
```

`grades.json` is the stored grades joined with their items, for example the `--json` output of:

```sql
SELECT g.item_id, g.ticker, g.score, g.band, g.rung, g.event_type, g.why, g.flags, g.confidence, g.read_source,
       g.magnitude_usd, g.magnitude_pct, g.status_label, g.thesis_drivers, g.note_hook,
       i.ticker AS item_ticker, i.title, i.published, i.nm_first_seen, i.excerpt, i.source_key, i.url
  FROM grades g JOIN items i ON i.id = g.item_id WHERE g.graded_at >= '<from>';
```

The script lists the raw grade fields that no row carries (for example `relations`), so a "no change" is trusted only
where the code does not read them.
