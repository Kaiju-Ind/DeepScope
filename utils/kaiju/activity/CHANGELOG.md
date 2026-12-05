# @kaiju-ind/activity

## 1.0.4 — 2026-11-30

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.4, @kaiju-ind/capability@1.1.0, @kaiju-ind/collection@1.0.4, @kaiju-ind/context@1.0.4, @kaiju-ind/pool@0.1.4, @kaiju-ind/result@1.0.4, @kaiju-ind/schema@1.1.0, @kaiju-ind/streams@0.1.4, @kaiju-ind/worker@1.2.0, @kaiju-ind/workflow@1.1.0

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.3, @kaiju-ind/capability@1.0.3, @kaiju-ind/collection@1.0.3, @kaiju-ind/context@1.0.3, @kaiju-ind/pool@0.1.3, @kaiju-ind/result@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/streams@0.1.3, @kaiju-ind/worker@1.1.0, @kaiju-ind/workflow@1.0.3

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.2, @kaiju-ind/capability@1.0.2, @kaiju-ind/collection@1.0.2, @kaiju-ind/context@1.0.2, @kaiju-ind/pool@0.1.2, @kaiju-ind/result@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/streams@0.1.2, @kaiju-ind/worker@1.0.2, @kaiju-ind/workflow@1.0.2

## 1.0.1 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.1, @kaiju-ind/capability@1.0.1, @kaiju-ind/collection@1.0.1, @kaiju-ind/context@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/pool@0.1.1, @kaiju-ind/result@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/streams@0.1.1, @kaiju-ind/worker@1.0.1, @kaiju-ind/workflow@1.0.1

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

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Request activities and child workflows through context triggers, including background acceptance through effects. Add
  standard latest-value progress reports, direct typed resource definitions, and durable cleanup registrations. Reuse
  process and thread providers for saved activity execution. Cover service integration, worker crashes, cleanup,
  cancellation, and operator repair with PostgreSQL container scenarios.
- Updated dependencies: @kaiju-ind/authz@0.1.0, @kaiju-ind/capability@1.0.0, @kaiju-ind/collection@1.0.0, @kaiju-ind/context@1.0.0, @kaiju-ind/duration@0.1.0, @kaiju-ind/pool@0.1.0, @kaiju-ind/result@1.0.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/streams@0.1.0, @kaiju-ind/worker@1.0.0, @kaiju-ind/workflow@1.0.0

