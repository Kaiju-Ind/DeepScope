# @kaiju-ind/schema

## 1.1.0 — 2026-11-30

### Minor changes

- [b8e1f93](https://github.com/Kaiju-Ind/Utils/commit/b8e1f939b8e124144134948dd0878f510aab66b0) Add `@kaiju-ind/schema/wire` for stored and wire data that changes over time. `wire.object()` keeps unknown fields instead of rejecting them. `wire.versioned()` reads every known revision of a contract, migrates it with `up()` steps and writes the latest revision. `wire.deprecated()` with `wire.track()` keeps reading a field while `encode()` stops writing it. The default object policy does not change.
- [2d3913e](https://github.com/Kaiju-Ind/Utils/commit/2d3913e59b59e6fe12639f78bb58e6c8dd786e19) Add `@kaiju-ind/schema/contract` for contracts that other languages read: `define()` names a schema with a version and a reader policy (`preserve` by default), `describe()` exports each direction's JSON Schema with the named rules a reader must apply, and the `portable` profile fails with a `ContractError` that lists every closure default, unnamed refine, transform, `unknown()`, opaque reader, closed object or closed enum. New rule readers: `instant()`, `decimal()`, `text()`, `json()` and `open()`. `schema.defaults()` now also takes a constant JSON value, which appears in JSON Schema as `default`. New `schema.named()` adds a predicate that other languages implement by name. Ordinary `jsonSchema()` output is unchanged.
- [dbd516f](https://github.com/Kaiju-Ind/Utils/commit/dbd516fc08af913d6ce1801360080223543f624f) Add contract bundles to `@kaiju-ind/schema/contract`. `bundle()` writes a committed `index.json` with SHA-256 digests and one file per contract; `stale()` finds files that are out of date. Every accepted fixture of a `preserve` contract gets a derived newer-writer case with an unknown field and an unknown open-enum value, and `verify()` runs all fixtures through the TypeScript definition. `diff()` classifies changes between two bundles as compatible or breaking, and `breaking()` keeps only the breaking ones.
- [785c5d0](https://github.com/Kaiju-Ind/Utils/commit/785c5d0f8d4660ec813326b2aa58cf508af7cdd7) Contracts in `@kaiju-ind/schema/contract` accept a `meta` option: JSON facts that are not part of the value's shape, such as a meter's unit, copied into the exported document for generators. In `@kaiju-ind/capability`, the meter reading timestamp now uses the named `rfc3339-instant` rule, and the session policy's `maximumBorrows` default is the constant `1` instead of a closure, so both export as portable contracts. Accepted and rejected values do not change.

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.4, @kaiju-ind/hono@0.1.4, @kaiju-ind/http@1.0.4, @kaiju-ind/query@1.0.4, @kaiju-ind/server@1.0.4

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.3, @kaiju-ind/hono@0.1.3, @kaiju-ind/http@1.0.3, @kaiju-ind/query@1.0.3, @kaiju-ind/server@1.0.3

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.2, @kaiju-ind/hono@0.1.2, @kaiju-ind/http@1.0.2, @kaiju-ind/query@1.0.2, @kaiju-ind/server@1.0.2

## 1.0.1 — 2026-11-25

### Patch changes

- [b931965](https://github.com/Kaiju-Ind/Utils/commit/b931965b299c329b8107d366e45f61f136c8a38a) Raise dependency floors past published advisories. Telemetry moves to OpenTelemetry 2.12.1 (the 0.223.2 experimental packages), which fixes unbounded W3C Baggage parsing in `@opentelemetry/core` (GHSA-8988-4f7v-96qf), and replaces the deprecated `@opentelemetry/sdk-trace-node` and `@opentelemetry/sdk-trace-base` with `@opentelemetry/sdk-trace`. Hono requires 4.13.19, past the `serveStatic`, `hono/jsx`, `csrf()`, `validator('form')`, RegExpRouter, `mount()` and `css` advisories. Zod requires 4.6.6 or later, past the unbounded array-issue allocation (GHSA-mrhx-c7xc-m3w5).
- Updated dependencies: @kaiju-ind/collection@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/hono@0.1.1, @kaiju-ind/http@1.0.1, @kaiju-ind/query@1.0.1, @kaiju-ind/server@1.0.1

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

### Patch changes

- Updated dependencies: @kaiju-ind/collection@1.0.0, @kaiju-ind/duration@0.1.0

