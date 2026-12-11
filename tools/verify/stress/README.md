# Stress verification

```sh
mise run verify firefox -- --only stress --seed 42 --minutes 10
mise run verify firefox -- --only stress --quick --seed 1      # CI-sized, about 3 minutes in all
mise run verify safari -- --stp --only stress --seed 42 --minutes 5
```

`index.ts` uses DeepScope like a careless heavy user. A seeded schedule
(`--seed`; the run prints it) opens up to `--tabs` tabs (default 24; 10 with
`--quick`) across `--windows` windows (4; 2), and for `--minutes` (5; 1.5)
switches tabs in bursts faster than scans finish, focuses windows, moves and
reorders tabs, closes tabs (preferring ones mid-scan) and windows, reopens
closed tabs (Firefox session restore), navigates, `location.replace`s, goes
back and forward, reloads in storms, `pushState`s, rewrites whole documents,
duplicates and pins tabs, opens `panel.html?tab=` and the Firefox sidebar, and
uses a private window (Firefox; the add-on is installed with private browsing
allowed). Halfway through (and at 80% in runs over 8 minutes) it leaves the
extension alone until the background unloads, then hammers it again.
`--no-real` keeps it to the local fixtures; `--no-idle` skips the idle wait.

The fixtures each carry one distinct generator (`STRESS_FIXTURES` in
`../fixtures.ts`), so a result naming another page's generator is a result
published for the wrong document. Results go to `--out` as `stress <invariant>`
records plus a `stress summary` with the action log; each failure carries the
seed, time, tab, the tab's last actions and its journal lines.

| Invariant | Checked |
| --- | --- |
| `inv1-current-document-results` | every 5 s, and at the end by visiting each tab: the stored result for the tab's current URL has the fixture's `must` names and no other fixture's marker |
| `inv2-badge` | every 5 s and in a final sweep: a non-blank badge equals the tab's current-URL result count |
| `inv3-closed-tab-cleanup`, `inv3-work-after-close` | no `rd:session*` keys, scheduler work or running matcher jobs for closed tabs; no scan events for a tab 8 s after it closed |
| `inv4-stuck-work`, `inv4-journal-errors` | the IndexedDB `work` store drains within 60 s; no error records; warnings and lost content scripts only right after the harness disturbed that tab |
| `inv5-memory` | Firefox only: extension process memory 20-50 s after activity stops is below 3x (or +400 MiB over) the start and not still growing |
| `inv6-private-not-persisted` | no stored key or value refers to a private tab |

A violation seen while running counts only if the next sample still shows it
and the harness has not touched the tab since. A disruptive action restarts
confirmation even when the incorrect result stays the same. If the browser
cannot create a normal window during startup, the scenario records a failed
`stress startup` result with the action errors and returns control to the driver,
which owns cleanup. It does not retry window creation indefinitely.

The stress folder separates the parts a maintainer needs to trace when a run
fails. `index.ts` composes the run. `schedule.ts` owns its options and single
random stream; `pages.ts` owns URLs and expected markers. `model.ts` keeps tab
and window identities, including closed/private tabs needed by later checks.
`actions.ts` changes browser state, while `observations.ts` reads extension
state. `checks.ts` owns the final visits and cleanup/memory checks, then
`report.ts` emits the invariant records and summary. Browser sessions remain
owned by the Firefox or Safari driver.

The verify tests exercise seeded choices, model lifetime and the scenario
dispatcher with controlled adapter responses. They do not replace the browser
stress command above or establish browser API support.
