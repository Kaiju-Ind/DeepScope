# @kaiju-ind/hono

## 0.1.4 — 2026-11-30

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.1.0, @kaiju-ind/http@1.0.4, @kaiju-ind/server@1.0.4

## 0.1.3 — 2026-11-29

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.0.3, @kaiju-ind/http@1.0.3, @kaiju-ind/server@1.0.3

## 0.1.2 — 2026-11-25

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.0.2, @kaiju-ind/http@1.0.2, @kaiju-ind/server@1.0.2

## 0.1.1 — 2026-11-25

### Patch changes

- [b931965](https://github.com/Kaiju-Ind/Utils/commit/b931965b299c329b8107d366e45f61f136c8a38a) Raise dependency floors past published advisories. Telemetry moves to OpenTelemetry 2.12.1 (the 0.223.2 experimental packages), which fixes unbounded W3C Baggage parsing in `@opentelemetry/core` (GHSA-8988-4f7v-96qf), and replaces the deprecated `@opentelemetry/sdk-trace-node` and `@opentelemetry/sdk-trace-base` with `@opentelemetry/sdk-trace`. Hono requires 4.13.19, past the `serveStatic`, `hono/jsx`, `csrf()`, `validator('form')`, RegExpRouter, `mount()` and `css` advisories. Zod requires 4.6.6 or later, past the unbounded array-issue allocation (GHSA-mrhx-c7xc-m3w5).
- Updated dependencies: @kaiju-ind/capability@1.0.1, @kaiju-ind/http@1.0.1, @kaiju-ind/server@1.0.1

## 0.1.0 — 2026-11-08

### Minor changes

- [ccab7c3](https://github.com/Kaiju-Ind/Utils/commit/ccab7c3752b017f014274c9fb088024737b755c3) Introduced the first shared Okikio utility release, reconciling duplicate implementations and regression fixes from the
  existing Platform, Crawl, and MediaD utility trees into one maintained source.

### Patch changes

- Updated dependencies: @kaiju-ind/capability@1.0.0, @kaiju-ind/http@1.0.0, @kaiju-ind/server@1.0.0

