# @kaiju-ind/capability

## 1.1.0 — 2026-11-30

### Minor changes

- [a76059e](https://github.com/Kaiju-Ind/Utils/commit/a76059e817c634895d534c7e3f66e44a61403e25) Session references, policies, claims and stored records now keep fields they do not know instead of rejecting them. A record written by a newer release still reads, and the store writes those fields back unchanged. Known fields are checked as before. The session contracts in the capability bundle now use `read: "preserve"` and carry newer-writer fixtures.
- [842215b](https://github.com/Kaiju-Ind/Utils/commit/842215bb8ea42bca279703ac12fbcb7a3a932737) Add `@kaiju-ind/capability/effect/meter/standard`: the standard usage meters (`usage.cpu.user`, `usage.cpu.system`, `usage.cpu.throttled`, `usage.memory.peak`, `usage.io.read`, `usage.io.write`, `usage.net.rx`, `usage.net.tx`, `usage.wall`, `usage.queue.wait`), all exact integers. `record(ctx, delta, { key })` records one reading per available counter of a `@kaiju-ind/runtime/usage` delta and skips unavailable counters; `wait()` records queue wait.
- [f39abb3](https://github.com/Kaiju-Ind/Utils/commit/f39abb3b87b3e9d879b87540a00d49f792a7d343) Meters can declare `value: 'integer'` or `value: 'decimal'` (with `scale`) so readings stay exact. `record()` accepts a `bigint` or a base-10 string for these kinds. An integer above 2^53 and every decimal travel as a string. `MeterReadingSchema.value` now accepts a number or a base-10 string. Meters defined without `value` keep the original `number` contract. New exports: `normalize`, `check`, `integer`, `decimal`, `readingSchema` and the `./effect/meter/value` subpath. TypeScript code that stores `reading.value` as `number` must widen that type to `number | string`.
- [6749a38](https://github.com/Kaiju-Ind/Utils/commit/6749a38a4f105c90faa0e5c781fb1bd1ebaa83de) Add `@kaiju-ind/capability/effect/contract`. It defines portable contracts for the effect envelope, the reading of every standard meter (`meterContract()` works for any meter) and the session reference and policy. Each contract carries fixtures, and meter contracts carry their unit and value kind as `meta`.
- [0986802](https://github.com/Kaiju-Ind/Utils/commit/09868020f83d5b339a75e99fb498b34c6d7e9622) Meters can declare their attributes (`type`, `required`, `cardinality`, `limit`, `deprecated`). `record()` throws on a wrong type or a missing required attribute, keeps undeclared attributes and reports one telemetry warning per meter and name, records low-cardinality values over the hourly limit as `other`, and writes a deprecated attribute under its replacement too. `readAttributes()` applies the same renames to stored readings.

### Patch changes

- [dc46188](https://github.com/Kaiju-Ind/Utils/commit/dc46188c99d7197be5fa9ca176330317664b03ad) Commit the capability contract bundle under `contracts/`, written by `contracts.ts`. A test fails when the bundle is out of date. Rust code generates its types from this bundle.
- [785c5d0](https://github.com/Kaiju-Ind/Utils/commit/785c5d0f8d4660ec813326b2aa58cf508af7cdd7) Contracts in `@kaiju-ind/schema/contract` accept a `meta` option: JSON facts that are not part of the value's shape, such as a meter's unit, copied into the exported document for generators. In `@kaiju-ind/capability`, the meter reading timestamp now uses the named `rfc3339-instant` rule, and the session policy's `maximumBorrows` default is the constant `1` instead of a closure, so both export as portable contracts. Accepted and rejected values do not change.
- Updated dependencies: @kaiju-ind/authz@0.1.4, @kaiju-ind/collection@1.0.4, @kaiju-ind/context@1.0.4, @kaiju-ind/env@1.0.4, @kaiju-ind/scheduler@1.1.0, @kaiju-ind/schema@1.1.0, @kaiju-ind/telemetry@0.3.0, @kaiju-ind/workflow@1.1.0

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.3, @kaiju-ind/collection@1.0.3, @kaiju-ind/context@1.0.3, @kaiju-ind/env@1.0.3, @kaiju-ind/scheduler@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/telemetry@0.2.2, @kaiju-ind/workflow@1.0.3

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.2, @kaiju-ind/collection@1.0.2, @kaiju-ind/context@1.0.2, @kaiju-ind/env@1.0.2, @kaiju-ind/scheduler@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/telemetry@0.2.1, @kaiju-ind/workflow@1.0.2

## 1.0.1 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.1, @kaiju-ind/collection@1.0.1, @kaiju-ind/context@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/env@1.0.1, @kaiju-ind/scheduler@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/telemetry@0.2.0, @kaiju-ind/workflow@1.0.1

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
- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Move entitlement checks to authz/entitlement, usage recording to capability/effect/meter, and codecs to schema/codec.
  Retire the three standalone packages and their old umbrella paths. Entitlement checks retain trusted definitions,
  ordered policy batches, denial errors, and limits from the Core scenario.
  
  Use env.define() and resource.document() instead of their redundant aliases. Share cancellation observation and snapshot
  validation across worker transports. See docs/maintenance/04-consolidation.md for migration steps and ownership limits.

### Minor changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Introduced the first shared Okikio utility release, reconciling duplicate implementations and regression fixes from the
  existing Platform, Crawl, and MediaD utility trees into one maintained source.
- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Request activities and child workflows through context triggers, including background acceptance through effects. Add
  standard latest-value progress reports, direct typed resource definitions, and durable cleanup registrations. Reuse
  process and thread providers for saved activity execution. Cover service integration, worker crashes, cleanup,
  cancellation, and operator repair with PostgreSQL container scenarios.

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.0, @kaiju-ind/collection@1.0.0, @kaiju-ind/context@1.0.0, @kaiju-ind/dispose@0.1.0, @kaiju-ind/duration@0.1.0, @kaiju-ind/env@1.0.0, @kaiju-ind/scheduler@1.0.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/telemetry@0.1.0

