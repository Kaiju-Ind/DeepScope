# @kaiju-ind/worker

## 1.2.0 — 2026-11-30

### Minor changes

- [8730200](https://github.com/Kaiju-Ind/Utils/commit/873020021c9e7c2b5a3d6cb2d036086af02a950a) Add the `posix-descendants` process tree mode. It finds every descendant of a child by parent ID, even one that starts its own process group, as Playwright browsers do, and stops them deepest first before the child. Descendants are tracked with a start identity, so a reused process ID is never signalled. The Deno and Node adapters support it on Linux and macOS, with a `refreshMs` setting for the scan interval.

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.4, @kaiju-ind/result@1.0.4, @kaiju-ind/runtime@1.2.0, @kaiju-ind/schema@1.1.0, @kaiju-ind/telemetry@0.3.0

## 1.1.0 — 2026-11-29

### Minor changes

- [1d3323c](https://github.com/Kaiju-Ind/Utils/commit/1d3323c486b2d01a066c7a393ef5fdca3ef284ab) Add `joinTree(timeoutMs)` to process handles from `start()`. It waits, without signalling, until the leader has exited and its POSIX process group is empty, and reports whether that happened in time. `start()` now returns `OwnedProcess`, which extends `Process`, so code that builds its own `Process` is unchanged.

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.3, @kaiju-ind/result@1.0.3, @kaiju-ind/runtime@1.1.0, @kaiju-ind/schema@1.0.3, @kaiju-ind/telemetry@0.2.2

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.2, @kaiju-ind/result@1.0.2, @kaiju-ind/runtime@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/telemetry@0.2.1

## 1.0.1 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.1, @kaiju-ind/result@1.0.1, @kaiju-ind/runtime@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/telemetry@0.2.0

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

- Updated dependencies: @kaiju-ind/context@1.0.0, @kaiju-ind/dispose@0.1.0, @kaiju-ind/result@1.0.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/telemetry@0.1.0

