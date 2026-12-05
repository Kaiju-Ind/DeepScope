# @kaiju-ind/workflow

## 1.1.0 — 2026-11-30

### Minor changes

- [736a9b7](https://github.com/Kaiju-Ind/Utils/commit/736a9b71fb4cf42c210447789cd1b495ba5898f9) Submit options take `rateLimit: { key, perSecond, burst }`. A submit over the rate saves nothing and resolves to `{ skipped: 'rate', key, retryAt }`; a repeated command key still returns its saved run. The PostgreSQL store keeps the rate as one GCRA instant per key and lists the `workflow.rate` capability.
- [5847f09](https://github.com/Kaiju-Ind/Utils/commit/5847f099b78d66535509ca624a62f34518abac33) Let a served host declare its own unit dimensions with `serve({ units })`, such as browser tabs or memory. An activity whose `demand` names a dimension is claimed only while that many units are free on the host, holds them until its attempt settles, and is charged their dominant share. `takeMany` takes the new `TakeOptions`, claimed jobs carry their `demand`, and `inspect.constraints()` reports the units each key holds as `held`.
- [546bc8a](https://github.com/Kaiju-Ind/Utils/commit/546bc8abd1b9a2e03ae90a6c1d37d5c5cdd710ec) Runs can name their place in a tenant tree. `client.trigger()` accepts `partition` (1 to 5 segments, such as `['org:acme', 'profile:eng']`) and `priority` (1 to 5, default 3). `workflow.partition` checks and encodes them. The PostgreSQL store saves both at first admission, keeps them out of the dedupe identity, gives children and successors their family's place, and stores each job's leaf (band, then partition) for fair claims.
- [9604020](https://github.com/Kaiju-Ind/Utils/commit/96040205321a54dfa36dd6bd6af7328e53104442) The worker saves telemetry progress from activity code. `progress.report()` and `progress.stages()` from `@kaiju-ind/telemetry/progress` on an attempt's context now reach the saved progress report through `latest()`, one write at a time, with newer snapshots replacing older ones while a write runs. The application's instrument still receives every notice.
- [ffbeaa3](https://github.com/Kaiju-Ind/Utils/commit/ffbeaa3cc5e9175dec120826de0bedc7ac162b36) Activities can name up to 4 constraint keys, such as a target host or a proxy pool. The PostgreSQL workflow store runs an activity only while every key has room, and `configureConstraint` sets a key's running-attempt limit, GCRA rate and pause. `configurePartition` also takes a rate. `constraint.check()`, `constraint.rate()` and `constraint.gcra()` are exported from `@kaiju-ind/workflow`. Keys are not part of an instruction's fingerprint.
- [07033f1](https://github.com/Kaiju-Ind/Utils/commit/07033f17005733a018f667a06ad37e84b5ec40d2) No setting can stop a priority band. `partition.band()` accepts only a band weight from `partition.bandFloor` (1,000) to `partition.bandCeiling` (64,000) milli-units, and the PostgreSQL workflow store refuses a pause, limit or rate on a band. Urgent work can take up to 64 parts in 65 of the claims, never all of them.
- [1973946](https://github.com/Kaiju-Ind/Utils/commit/19739462d45f2ff607301d4dd631dcab3917292f) Cap each tenant's part of a shared constraint key with `share`, and hold resource session borrows as units of the key `constraint.session(id)`. Inspection lists the share and explains a job that waits for its tenant's share.
- [1cc38ea](https://github.com/Kaiju-Ind/Utils/commit/1cc38eaf9fccc491bd22eb54ea5650c55c933a9c) A constraint key's `maxActive` now counts units, and an activity can hold several units of a key with `demand`, so one key models a shared pool such as 40 proxy connections. The PostgreSQL workflow store keeps one `capacity` row per unit and claims free units with `SKIP LOCKED`, so hosts that share a key no longer wait on one key row. Units free themselves when the attempt ends, is retried or loses its lease. A claim charges the job's dominant share of the capacity instead of 1. Schema revision 6 adds the table and the `demand` column. `@kaiju-ind/scheduler/fair` exports `cost`; `constraint.demand()` and `constraint.units()` check and read a demand. Generated SQL aliases are now `_once`, `_item` and `_row`.

### Patch changes

- [2cbae11](https://github.com/Kaiju-Ind/Utils/commit/2cbae111fa1b9a5cd90a825b2d2603c031da1b6b) `workflow.serve()` fills free slots in one scan pass: up to `claimBatch` claims of each kind (default 16, from 1 to 64) instead of one claim per pass, and skips the next-deadline query after a pass that claimed work.
- [8287f7d](https://github.com/Kaiju-Ind/Utils/commit/8287f7d927f8df96b86227320b838156ee3f8f42) The PostgreSQL workflow store keeps a backlog hint, one row per leaf, definition and finalizer flag, written by a trigger when a job becomes ready. A claim reads the hint instead of counting every ready job, so the fair pick no longer grows with the number of ready jobs. Claims do not write the hint; a claim that finds a hinted leaf empty repairs its row under a version check. Schema revision 5 adds the table and fills it at upgrade. `partition.prefixes` is now a single pass over the key.
- Updated dependencies: @kaiju-ind/activity@1.0.4, @kaiju-ind/authz@0.1.4, @kaiju-ind/capability@1.1.0, @kaiju-ind/collection@1.0.4, @kaiju-ind/context@1.0.4, @kaiju-ind/result@1.0.4, @kaiju-ind/scheduler@1.1.0, @kaiju-ind/schema@1.1.0, @kaiju-ind/task@0.1.4, @kaiju-ind/telemetry@0.3.0

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/activity@1.0.3, @kaiju-ind/authz@0.1.3, @kaiju-ind/capability@1.0.3, @kaiju-ind/collection@1.0.3, @kaiju-ind/context@1.0.3, @kaiju-ind/result@1.0.3, @kaiju-ind/scheduler@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/task@0.1.3, @kaiju-ind/telemetry@0.2.2

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/activity@1.0.2, @kaiju-ind/authz@0.1.2, @kaiju-ind/capability@1.0.2, @kaiju-ind/collection@1.0.2, @kaiju-ind/context@1.0.2, @kaiju-ind/result@1.0.2, @kaiju-ind/scheduler@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/task@0.1.2, @kaiju-ind/telemetry@0.2.1

## 1.0.1 — 2026-11-25

### Patch changes

- [b931965](https://github.com/Kaiju-Ind/Utils/commit/b931965b299c329b8107d366e45f61f136c8a38a) Raise dependency floors past published advisories. Telemetry moves to OpenTelemetry 2.12.1 (the 0.223.2 experimental packages), which fixes unbounded W3C Baggage parsing in `@opentelemetry/core` (GHSA-8988-4f7v-96qf), and replaces the deprecated `@opentelemetry/sdk-trace-node` and `@opentelemetry/sdk-trace-base` with `@opentelemetry/sdk-trace`. Hono requires 4.13.19, past the `serveStatic`, `hono/jsx`, `csrf()`, `validator('form')`, RegExpRouter, `mount()` and `css` advisories. Zod requires 4.6.6 or later, past the unbounded array-issue allocation (GHSA-mrhx-c7xc-m3w5).
- [afa390c](https://github.com/Kaiju-Ind/Utils/commit/afa390c8473dbcab2a813bf2388968f3c9329068) Remove quadratic work found by benchmarking every package. The memory queue and the memory activity dispatch built a set of every live claim id for each new claim, and scanned every item for expired claims on each claim, completion and renewal. They now keep the live ids in a set and skip the expiry scan until the earliest claim can expire, and dispatch counts unfinished items instead of scanning them on admission. Adding, claiming and completing 1,000 items drops from 47.6 to 1.2 ms in the queue and from 51.6 to 8.4 ms in dispatch, on Bun. A queue claim of one item now finds it in one pass. `record.map`, `filter` and `omit` write their frozen result directly instead of through `fromEntries` (6 to 11 times faster), and record and JSON-copy validation read one property descriptor at a time instead of building them all at once (about twice as fast for JSON copies in V8). Behavior and error messages are unchanged.
- Updated dependencies: @kaiju-ind/activity@1.0.1, @kaiju-ind/authz@0.1.1, @kaiju-ind/capability@1.0.1, @kaiju-ind/collection@1.0.1, @kaiju-ind/context@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/result@1.0.1, @kaiju-ind/scheduler@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/task@0.1.1, @kaiju-ind/telemetry@0.2.0

## 1.0.0 — 2026-11-08

### Major changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Consolidate 37 utility packages into 27 with shared contracts and explicit subpaths. Capability owns effects,
  requirements, resilience and resources; Collection owns catalogs and records; Scheduler owns capacity, concurrency and
  queues. Result owns failure and fault APIs. Format owns CSV and Sitemap. Runtime replaces Deno, Storage replaces
  Postgres, and Worker owns thread and process protocols. Consumers must update package dependencies and imports.
  
  Use native Schema builders and explicit codecs for application-to-wire conversions across failures, effects, workflows,
  HTTP and storage. Keep Zod as an optional adapter. Preserve exact catalog selections and truthful record enumeration.
  Expand Input for structural browser mocks and native browser types. Support richer duration inputs and explicit clock
  ownership.
  
  Add bounded PostgreSQL queues with shared admission, deduplication, leased claims, expiry fencing, retry and retention.
  Join cancellation and cleanup work, roll back failed codec operations, preserve stream cleanup outcomes, and retain
  progress and instrumentation without giving observers authority over completed work.

### Minor changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Introduced the first shared Okikio utility release, reconciling duplicate implementations and regression fixes from the
  existing Platform, Crawl, and MediaD utility trees into one maintained source.
- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Request activities and child workflows through context triggers, including background acceptance through effects. Add
  standard latest-value progress reports, direct typed resource definitions, and durable cleanup registrations. Reuse
  process and thread providers for saved activity execution. Cover service integration, worker crashes, cleanup,
  cancellation, and operator repair with PostgreSQL container scenarios.

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.0, @kaiju-ind/capability@1.0.0, @kaiju-ind/collection@1.0.0, @kaiju-ind/context@1.0.0, @kaiju-ind/dispose@0.1.0, @kaiju-ind/duration@0.1.0, @kaiju-ind/result@1.0.0, @kaiju-ind/scheduler@1.0.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/task@0.1.0, @kaiju-ind/telemetry@0.1.0

