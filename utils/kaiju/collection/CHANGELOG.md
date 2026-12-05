# @kaiju-ind/collection

## 1.0.4 — 2026-11-30

### Patch changes

- Updated dependencies: @kaiju-ind/schema@1.1.0

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/schema@1.0.3

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/schema@1.0.2

## 1.0.1 — 2026-11-25

### Patch changes

- [afa390c](https://github.com/Kaiju-Ind/Utils/commit/afa390c8473dbcab2a813bf2388968f3c9329068) Remove quadratic work found by benchmarking every package. The memory queue and the memory activity dispatch built a set of every live claim id for each new claim, and scanned every item for expired claims on each claim, completion and renewal. They now keep the live ids in a set and skip the expiry scan until the earliest claim can expire, and dispatch counts unfinished items instead of scanning them on admission. Adding, claiming and completing 1,000 items drops from 47.6 to 1.2 ms in the queue and from 51.6 to 8.4 ms in dispatch, on Bun. A queue claim of one item now finds it in one pass. `record.map`, `filter` and `omit` write their frozen result directly instead of through `fromEntries` (6 to 11 times faster), and record and JSON-copy validation read one property descriptor at a time instead of building them all at once (about twice as fast for JSON copies in V8). Behavior and error messages are unchanged.
- Updated dependencies: @kaiju-ind/schema@1.0.1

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

