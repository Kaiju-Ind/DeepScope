# @kaiju-ind/telemetry

## 0.3.0 — 2026-11-30

### Minor changes

- [15baa27](https://github.com/Kaiju-Ind/Utils/commit/15baa273fe9105952d3a4a335f42cdd5f1c7917d) Add `@kaiju-ind/telemetry/progress`. `report()` sends a progress notice; `stages()` times nested stages with exclusive and inclusive milliseconds and ordered start and end notices; `latest()` is a reporter that keeps the newest snapshot per key within a byte budget and passes every event on to another reporter.

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.4, @kaiju-ind/pool@0.1.4, @kaiju-ind/result@1.0.4, @kaiju-ind/scheduler@1.1.0, @kaiju-ind/schema@1.1.0, @kaiju-ind/server@1.0.4, @kaiju-ind/worker@1.2.0

## 0.2.2 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.3, @kaiju-ind/pool@0.1.3, @kaiju-ind/result@1.0.3, @kaiju-ind/scheduler@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/server@1.0.3, @kaiju-ind/worker@1.1.0

## 0.2.1 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.2, @kaiju-ind/pool@0.1.2, @kaiju-ind/result@1.0.2, @kaiju-ind/scheduler@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/server@1.0.2, @kaiju-ind/worker@1.0.2

## 0.2.0 — 2026-11-25

### Minor changes

- [3a0d916](https://github.com/Kaiju-Ind/Utils/commit/3a0d916b219a04f90aec1e905002eb6d4c3efab4) Move dependencies to their latest releases. Telemetry's optional OpenTelemetry packages move to the 3.1.1 stable line, the 0.301.2 exporters and API 1.10.0; callers that pass their own OpenTelemetry 2.x providers or exporters should upgrade them too. LogTape keeps its own OpenTelemetry logs tree. Duration uses `temporal-polyfill` 1.0.8, storage uses `postgres` 4.1.1, and the `@std/async` and `@std/http` floors move to 1.5.1 and 1.1.4.

### Patch changes

- [b931965](https://github.com/Kaiju-Ind/Utils/commit/b931965b299c329b8107d366e45f61f136c8a38a) Raise dependency floors past published advisories. Telemetry moves to OpenTelemetry 2.12.1 (the 0.223.2 experimental packages), which fixes unbounded W3C Baggage parsing in `@opentelemetry/core` (GHSA-8988-4f7v-96qf), and replaces the deprecated `@opentelemetry/sdk-trace-node` and `@opentelemetry/sdk-trace-base` with `@opentelemetry/sdk-trace`. Hono requires 4.13.19, past the `serveStatic`, `hono/jsx`, `csrf()`, `validator('form')`, RegExpRouter, `mount()` and `css` advisories. Zod requires 4.6.6 or later, past the unbounded array-issue allocation (GHSA-mrhx-c7xc-m3w5).
- Updated dependencies: @kaiju-ind/collection@1.0.1, @kaiju-ind/pool@0.1.1, @kaiju-ind/result@1.0.1, @kaiju-ind/scheduler@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/server@1.0.1, @kaiju-ind/worker@1.0.1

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

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.0, @kaiju-ind/pool@0.1.0, @kaiju-ind/result@1.0.0, @kaiju-ind/scheduler@1.0.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/server@1.0.0, @kaiju-ind/worker@1.0.0

