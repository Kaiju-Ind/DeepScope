# @kaiju-ind/server

## 1.0.4 — 2026-11-30

### Patch changes

- [5cef7e0](https://github.com/Kaiju-Ind/Utils/commit/5cef7e0b83e414ab256a12aa7113ae52c5370197) Release discarded response producers when negotiation selects 406 or a conditional request selects 304. Preserve text and byte chunks while cancelling pending native stream reads through their owned reader.
- [7b4af26](https://github.com/Kaiju-Ind/Utils/commit/7b4af26206995aa25119f30bb4f1b49dbf5a3e67) Keep caller cancellation and request deadlines active during asynchronous response validation. Release the original unused producer and any distinct late transformed producer without reading them or waiting for cleanup. Preserve the original cancellation reason, the deadline problem, existing reader ownership and ordinary validation failures; do not cancel an identical producer twice.
- [2262601](https://github.com/Kaiju-Ind/Utils/commit/226260102cc9ca568c7fcf6581c7792e2637de31) Preserve authored raw-response flags and operation-owned resource and problem types in single-method endpoints. Accept complete method-map handler sets in service implementations, matching the existing runtime and documented authoring flow.
- [844d25e](https://github.com/Kaiju-Ind/Utils/commit/844d25eb45b5836c91a1df9a64200991fd2305e0) Cancel unread request bodies when request setup fails, without waiting for borrowed source cleanup. Preserve native request options and keepalive byte bodies when applying the owned signal or a body limit.
- [3c9e611](https://github.com/Kaiju-Ind/Utils/commit/3c9e611fe1a13b8816fa97c44469320f297baade) Keep request-body deadlines active while a read is pending, and cancel unread input when its response completes or its caller aborts. Preserve the original cancellation reason; unread sources remain borrowed, so response completion and runtime disposal do not wait for their asynchronous cancellation.
- [70a1772](https://github.com/Kaiju-Ind/Utils/commit/70a177202aa27fbc94c611b68abb4cbecb3d737e) Release unused response producers after request cancellation or result rejection. Preserve the selected cancellation or problem response without reading the discarded body or waiting for its cleanup.
- [4422f2d](https://github.com/Kaiju-Ind/Utils/commit/4422f2db07f20e7080cf0ec35bf934649cb4f07b) Keep fixed handler fields under the service's ownership when adapters contribute request values. Make concurrent and reentrant shutdown calls join the same resource cleanup and observe its failure.
- Updated dependencies: @kaiju-ind/authz@0.1.4, @kaiju-ind/capability@1.1.0, @kaiju-ind/collection@1.0.4, @kaiju-ind/context@1.0.4, @kaiju-ind/env@1.0.4, @kaiju-ind/http@1.0.4, @kaiju-ind/query@1.0.4, @kaiju-ind/result@1.0.4, @kaiju-ind/schema@1.1.0, @kaiju-ind/streams@0.1.4, @kaiju-ind/telemetry@0.3.0, @kaiju-ind/workflow@1.1.0

## 1.0.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/authz@0.1.3, @kaiju-ind/capability@1.0.3, @kaiju-ind/collection@1.0.3, @kaiju-ind/context@1.0.3, @kaiju-ind/env@1.0.3, @kaiju-ind/http@1.0.3, @kaiju-ind/query@1.0.3, @kaiju-ind/result@1.0.3, @kaiju-ind/schema@1.0.3, @kaiju-ind/telemetry@0.2.2, @kaiju-ind/workflow@1.0.3

## 1.0.2 — 2026-11-25

### Patch changes

- [6083eb1](https://github.com/Kaiju-Ind/Utils/commit/6083eb145239b3b2d701da11c559adc16fd392c9) Select response representations by status and media, preserve plain meta/data fields, and retain HTTP status on response validation failures.
- Updated dependencies: @kaiju-ind/authz@0.1.2, @kaiju-ind/capability@1.0.2, @kaiju-ind/collection@1.0.2, @kaiju-ind/context@1.0.2, @kaiju-ind/env@1.0.2, @kaiju-ind/http@1.0.2, @kaiju-ind/query@1.0.2, @kaiju-ind/result@1.0.2, @kaiju-ind/schema@1.0.2, @kaiju-ind/telemetry@0.2.1, @kaiju-ind/workflow@1.0.2

## 1.0.1 — 2026-11-25

### Patch changes

- [3a0d916](https://github.com/Kaiju-Ind/Utils/commit/3a0d916b219a04f90aec1e905002eb6d4c3efab4) Move dependencies to their latest releases. Telemetry's optional OpenTelemetry packages move to the 3.1.1 stable line, the 0.301.2 exporters and API 1.10.0; callers that pass their own OpenTelemetry 2.x providers or exporters should upgrade them too. LogTape keeps its own OpenTelemetry logs tree. Duration uses `temporal-polyfill` 1.0.8, storage uses `postgres` 4.1.1, and the `@std/async` and `@std/http` floors move to 1.5.1 and 1.1.4.
- Updated dependencies: @kaiju-ind/authz@0.1.1, @kaiju-ind/capability@1.0.1, @kaiju-ind/collection@1.0.1, @kaiju-ind/context@1.0.1, @kaiju-ind/duration@0.1.1, @kaiju-ind/env@1.0.1, @kaiju-ind/http@1.0.1, @kaiju-ind/query@1.0.1, @kaiju-ind/result@1.0.1, @kaiju-ind/schema@1.0.1, @kaiju-ind/telemetry@0.2.0, @kaiju-ind/workflow@1.0.1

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

- Updated dependencies: @kaiju-ind/authz@0.1.0, @kaiju-ind/capability@1.0.0, @kaiju-ind/collection@1.0.0, @kaiju-ind/context@1.0.0, @kaiju-ind/duration@0.1.0, @kaiju-ind/env@1.0.0, @kaiju-ind/http@1.0.0, @kaiju-ind/query@1.0.0, @kaiju-ind/result@1.0.0, @kaiju-ind/schema@1.0.0, @kaiju-ind/telemetry@0.1.0, @kaiju-ind/workflow@1.0.0

