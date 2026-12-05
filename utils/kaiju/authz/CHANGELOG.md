# @kaiju-ind/authz

## 0.1.4 — 2026-11-30

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.1.0, @kaiju-ind/collection@1.0.4, @kaiju-ind/context@1.0.4, @kaiju-ind/schema@1.1.0

## 0.1.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.0.3, @kaiju-ind/collection@1.0.3, @kaiju-ind/context@1.0.3, @kaiju-ind/schema@1.0.3

## 0.1.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.0.2, @kaiju-ind/collection@1.0.2, @kaiju-ind/context@1.0.2, @kaiju-ind/schema@1.0.2

## 0.1.1 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.0.1, @kaiju-ind/collection@1.0.1, @kaiju-ind/context@1.0.1, @kaiju-ind/schema@1.0.1

## 0.1.0 — 2026-11-08

### Minor changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Introduced the first shared Okikio utility release, reconciling duplicate implementations and regression fixes from the
  existing Platform, Crawl, and MediaD utility trees into one maintained source.
- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Move entitlement checks to authz/entitlement, usage recording to capability/effect/meter, and codecs to schema/codec.
  Retire the three standalone packages and their old umbrella paths. Entitlement checks retain trusted definitions,
  ordered policy batches, denial errors, and limits from the Core scenario.
  
  Use env.define() and resource.document() instead of their redundant aliases. Share cancellation observation and snapshot
  validation across worker transports. See docs/maintenance/04-consolidation.md for migration steps and ownership limits.

### Patch changes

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
- Updated dependencies: @kaiju-ind/capability@1.0.0, @kaiju-ind/collection@1.0.0, @kaiju-ind/context@1.0.0, @kaiju-ind/schema@1.0.0

