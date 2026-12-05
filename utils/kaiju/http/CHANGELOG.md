# @kaiju-ind/http

## 1.0.4 — 2026-11-30

### Patch changes

- [9c9a946](https://github.com/Kaiju-Ind/Utils/commit/9c9a9469cf15c9dea9d1de31db4f07e3197dde1e) Preserve response cancellation while a source read is pending. Retain the caller reason, release the reader promptly and keep source cleanup failures on the cancellation Promise. Server observers report aborted delivery instead of a false stream failure.
- Updated dependencies: @kaiju-ind/collection@1.0.4, @kaiju-ind/hash@0.2.3, @kaiju-ind/schema@1.1.0, @kaiju-ind/streams@0.1.4

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.3, @kaiju-ind/hash@0.2.2, @kaiju-ind/schema@1.0.3, @kaiju-ind/streams@0.1.3

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.2, @kaiju-ind/hash@0.2.1, @kaiju-ind/schema@1.0.2, @kaiju-ind/streams@0.1.2

## 1.0.1 — 2026-11-25

### Patch changes

- [3a0d916](https://github.com/Kaiju-Ind/Utils/commit/3a0d916b219a04f90aec1e905002eb6d4c3efab4) Move dependencies to their latest releases. Telemetry's optional OpenTelemetry packages move to the 3.1.1 stable line, the 0.301.2 exporters and API 1.10.0; callers that pass their own OpenTelemetry 2.x providers or exporters should upgrade them too. LogTape keeps its own OpenTelemetry logs tree. Duration uses `temporal-polyfill` 1.0.8, storage uses `postgres` 4.1.1, and the `@std/async` and `@std/http` floors move to 1.5.1 and 1.1.4.
- Updated dependencies: @kaiju-ind/collection@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/hash@0.2.0, @kaiju-ind/schema@1.0.1, @kaiju-ind/streams@0.1.1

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
- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Move entitlement checks to authz/entitlement, usage recording to capability/effect/meter, and codecs to schema/codec.
  Retire the three standalone packages and their old umbrella paths. Entitlement checks retain trusted definitions,
  ordered policy batches, denial errors, and limits from the Core scenario.
  
  Use env.define() and resource.document() instead of their redundant aliases. Share cancellation observation and snapshot
  validation across worker transports. See docs/maintenance/04-consolidation.md for migration steps and ownership limits.
- [2a2c799](https://github.com/Kaiju-Ind/Utils/commit/2a2c79907a08c5ead4e0809ae4435cd6e2c01792) Use `@kaiju-ind/http/client` to call an upstream without a service definition. The client preserves the caller's
  cancellation reason, bounds JSON response reads, and keeps a request deadline active through streaming when selected.

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.0, @kaiju-ind/dispose@0.1.0, @kaiju-ind/duration@0.1.0, @kaiju-ind/hash@0.1.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/streams@0.1.0

