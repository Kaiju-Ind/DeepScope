# Utilities in DeepScope

To change an RPC timeout, start at
[the messaging caller](../apps/extension/src/lib/messaging/rpc.ts). It imports
`@utils/context`. The [extension manifest](../apps/extension/package.json)
maps that name to the complete local Context package at
[`utils/kaiju/context/`](./kaiju/context/README.md).

## Complete package copies

The extension resolves the following imports through local pnpm workspace
aliases. Upstream manifests and internal package imports retain their names.

| Extension import | Complete source directory | Example caller |
| --- | --- | --- |
| `@utils/context` | `utils/kaiju/context/` | `apps/extension/src/lib/messaging/rpc.ts` |
| `@utils/dispose` | `utils/dispose/` | `apps/extension/src/lib/matcher/workers/pool.ts` |
| `@utils/duration/temporal` | `utils/duration/` | `apps/extension/src/lib/browser/native-temporal.ts` |
| `@utils/result` | `utils/kaiju/result/` | `apps/extension/src/lib/messaging/result.ts` |
| `@utils/scheduler/capacity` | `utils/kaiju/scheduler/` | `apps/extension/src/lib/scheduler/budget.ts` |

These packages and their copied workspace dependencies come from
Kaiju Utils commit `f7135abf954c6d75d6feba0514d2a85b75570e11`. The copy includes
upstream package tests, build entrypoints and notices. [The MIT licence](./LICENSE)
covers the Kaiju Utils source. Browser policy, including matcher limits,
IndexedDB data ownership and the native Temporal adapter, belongs to DeepScope.

### Update a complete package

1. Read the caller and the package's export map. Pick an exact upstream commit.
2. Extract the package directory from that commit to an empty staging directory
   with `git archive`. Trace workspace dependencies from the manifests and
   include their complete package directories if they change or are newly
   needed. Compare the staging directories with the proposed copies using
   `git diff --no-index`. Keep the source files, manifests and notices intact.
3. Update the local workspace aliases or lockfile where the graph changes.
   Verify a credential-free frozen install, affected package and browser
   behavior, and the packaged extension in the benchmark environment. Include
   the exact source revision and verification evidence in the change.

The copied packages retain their original test and build entrypoints. DeepScope
runs supported copied tests through its own Vitest setup. Upstream-only
entrypoints can require the Deno or server setup in Kaiju Utils.

## Tests

The root Utils Vitest project runs compatible tests from Dispose and Duration
using the Node test shim. The extension tests exercise the utility exports it
uses. Most tests retained under `utils/kaiju/` expect the upstream test
environment. Run those through the pinned Kaiju Utils checkout when needed.

The extension owns [durable matcher and analysis claims](../apps/extension/src/lib/scheduler/database.ts)
and [native Temporal selection](../apps/extension/src/lib/browser/native-temporal.ts).

## Historical selective copy

The former selective packages, sync recipe, queue extensions, and browser
store prototypes are preserved in [the pre-retirement tree](https://github.com/Kaiju-Ind/DeepScope/tree/387ac8ff4686cc779847c65851f342a1a3eac707).
That tree contains the test code, root lockfile, and original notices.
See its Utils guide for the original provenance.
