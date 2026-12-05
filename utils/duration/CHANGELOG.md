# @kaiju-ind/duration

## 0.1.1 — 2026-11-25

### Patch changes

- [3a0d916](https://github.com/Kaiju-Ind/Utils/commit/3a0d916b219a04f90aec1e905002eb6d4c3efab4) Move dependencies to their latest releases. Telemetry's optional OpenTelemetry packages move to the 3.1.1 stable line, the 0.301.2 exporters and API 1.10.0; callers that pass their own OpenTelemetry 2.x providers or exporters should upgrade them too. LogTape keeps its own OpenTelemetry logs tree. Duration uses `temporal-polyfill` 1.0.8, storage uses `postgres` 4.1.1, and the `@std/async` and `@std/http` floors move to 1.5.1 and 1.1.4.

## 0.1.0 — 2026-11-08

### Minor changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Introduced the first shared Okikio utility release, reconciling duplicate implementations and regression fixes from the
  existing Platform, Crawl, and MediaD utility trees into one maintained source.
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

