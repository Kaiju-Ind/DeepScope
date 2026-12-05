# @kaiju-ind/runtime

## 1.2.0 — 2026-11-30

### Minor changes

- [8730200](https://github.com/Kaiju-Ind/Utils/commit/873020021c9e7c2b5a3d6cb2d036086af02a950a) Add the `posix-descendants` process tree mode. It finds every descendant of a child by parent ID, even one that starts its own process group, as Playwright browsers do, and stops them deepest first before the child. Descendants are tracked with a start identity, so a reused process ID is never signalled. The Deno and Node adapters support it on Linux and macOS, with a `refreshMs` setting for the scan interval.
- [c7adc0b](https://github.com/Kaiju-Ind/Utils/commit/c7adc0b53eb2b6afbbdab20353d1c4a474da3be2) Add `@kaiju-ind/runtime/usage`: `read()`, `delta()`, `sample()` and `measure()` return exact CPU, memory, storage and network counters for a process (from `/proc`) or for the current cgroup (from cgroup v2), as `bigint` values. A counter the host does not expose is `'unavailable'` instead of zero.

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.4, @kaiju-ind/schema@1.1.0, @kaiju-ind/streams@0.1.4, @kaiju-ind/worker@1.2.0

## 1.1.0 — 2026-11-29

### Minor changes

- [1e616f3](https://github.com/Kaiju-Ind/Utils/commit/1e616f33c1173a69367e8af5181845e8f60f20a7) Ship the Deno adapters on npm under the `deno` export condition. Deno consumers of the private registry can now import `@kaiju-ind/runtime/deno/*`, such as the Deno process, file and signal adapters. Node, Bun and browsers still cannot resolve them.

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/streams@0.1.3, @kaiju-ind/worker@1.1.0

## 1.0.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/streams@0.1.2, @kaiju-ind/worker@1.0.2

## 1.0.1 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/context@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/streams@0.1.1, @kaiju-ind/worker@1.0.1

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

- Updated dependencies: @kaiju-ind/context@1.0.0, @kaiju-ind/dispose@0.1.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/streams@0.1.0, @kaiju-ind/worker@1.0.0

