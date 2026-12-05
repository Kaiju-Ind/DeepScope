# @kaiju-ind/scheduler

## 1.1.0 — 2026-11-30

### Minor changes

- [6ff41e8](https://github.com/Kaiju-Ind/Utils/commit/6ff41e8f3f14a43a082dedadaeb5de49d7a01ee2) Add `capacity.fair`: atomic in-process leases served by tenant in dominant-share order, so one tenant's large request blocks only that tenant, with "reserve after waiting" against starvation and weights as data.
- [e261523](https://github.com/Kaiju-Ind/Utils/commit/e2615237ddc293cfd6bc47925814c5978ee85b67) Add `@kaiju-ind/scheduler/fair`, an in-memory hierarchical fair scheduler. Items carry a partition path (for example organization, profile, endpoint); every level shares work by weight, so a heavy tenant cannot starve others. Nodes take `weight`, `maxActive`, `rate` and `paused`; items take a priority band, a lane, a demand and shared constraint keys. `settle()` corrects the charge with the held time. `snapshot()` and `explain()` report why work is held back.
- [1cc38ea](https://github.com/Kaiju-Ind/Utils/commit/1cc38eaf9fccc491bd22eb54ea5650c55c933a9c) A constraint key's `maxActive` now counts units, and an activity can hold several units of a key with `demand`, so one key models a shared pool such as 40 proxy connections. The PostgreSQL workflow store keeps one `capacity` row per unit and claims free units with `SKIP LOCKED`, so hosts that share a key no longer wait on one key row. Units free themselves when the attempt ends, is retried or loses its lease. A claim charges the job's dominant share of the capacity instead of 1. Schema revision 6 adds the table and the `demand` column. `@kaiju-ind/scheduler/fair` exports `cost`; `constraint.demand()` and `constraint.units()` check and read a demand. Generated SQL aliases are now `_once`, `_item` and `_row`.

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.4, @kaiju-ind/context@1.0.4, @kaiju-ind/result@1.0.4, @kaiju-ind/schema@1.1.0, @kaiju-ind/telemetry@0.3.0

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.3, @kaiju-ind/context@1.0.3, @kaiju-ind/result@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/telemetry@0.2.2

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.2, @kaiju-ind/context@1.0.2, @kaiju-ind/result@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/telemetry@0.2.1

## 1.0.1 — 2026-11-25

### Patch changes

- [3a0d916](https://github.com/Kaiju-Ind/Utils/commit/3a0d916b219a04f90aec1e905002eb6d4c3efab4) Move dependencies to their latest releases. Telemetry's optional OpenTelemetry packages move to the 3.1.1 stable line, the 0.301.2 exporters and API 1.10.0; callers that pass their own OpenTelemetry 2.x providers or exporters should upgrade them too. LogTape keeps its own OpenTelemetry logs tree. Duration uses `temporal-polyfill` 1.0.8, storage uses `postgres` 4.1.1, and the `@std/async` and `@std/http` floors move to 1.5.1 and 1.1.4.
- [b931965](https://github.com/Kaiju-Ind/Utils/commit/b931965b299c329b8107d366e45f61f136c8a38a) Raise dependency floors past published advisories. Telemetry moves to OpenTelemetry 2.12.1 (the 0.223.2 experimental packages), which fixes unbounded W3C Baggage parsing in `@opentelemetry/core` (GHSA-8988-4f7v-96qf), and replaces the deprecated `@opentelemetry/sdk-trace-node` and `@opentelemetry/sdk-trace-base` with `@opentelemetry/sdk-trace`. Hono requires 4.13.19, past the `serveStatic`, `hono/jsx`, `csrf()`, `validator('form')`, RegExpRouter, `mount()` and `css` advisories. Zod requires 4.6.6 or later, past the unbounded array-issue allocation (GHSA-mrhx-c7xc-m3w5).
- [afa390c](https://github.com/Kaiju-Ind/Utils/commit/afa390c8473dbcab2a813bf2388968f3c9329068) Remove quadratic work found by benchmarking every package. The memory queue and the memory activity dispatch built a set of every live claim id for each new claim, and scanned every item for expired claims on each claim, completion and renewal. They now keep the live ids in a set and skip the expiry scan until the earliest claim can expire, and dispatch counts unfinished items instead of scanning them on admission. Adding, claiming and completing 1,000 items drops from 47.6 to 1.2 ms in the queue and from 51.6 to 8.4 ms in dispatch, on Bun. A queue claim of one item now finds it in one pass. `record.map`, `filter` and `omit` write their frozen result directly instead of through `fromEntries` (6 to 11 times faster), and record and JSON-copy validation read one property descriptor at a time instead of building them all at once (about twice as fast for JSON copies in V8). Behavior and error messages are unchanged.
- Updated dependencies: @kaiju-ind/collection@1.0.1, @kaiju-ind/context@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/result@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/telemetry@0.2.0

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

### Patch changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Bounded queue, ordered mapping, and unordered mapping now retain the exact first mapper failure after cancelling and
  joining admitted siblings. A mapper that throws `undefined` previously rejected with the native abort `DOMException`; it
  now rejects with `undefined`. Null, string, object, and Error failures retain their original values and identity. No
  caller API changes are required.
  
  Ordered mapping now joins admitted work even when closing the input iterator fails. When operation and source cleanup
  both fail, an `AggregateError` retains both values in that order and keeps the operation failure as its `cause`. A
  source cleanup failure alone is rethrown unchanged.
- Updated dependencies: @kaiju-ind/collection@1.0.0, @kaiju-ind/context@1.0.0, @kaiju-ind/duration@0.1.0, @kaiju-ind/result@1.0.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/telemetry@0.1.0

