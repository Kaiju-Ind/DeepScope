---
name: use-utils
description: Select, adopt, verify, update or debug the local utility packages (`@utils/*` in `utils/`, copied from Kaiju-Ind/Utils) before writing a generic utility. Use for context, task, activity, workflow and history, dispatch, scheduler capacity and queue, pool, worker threads and protocol, IndexedDB and memory stores, result, failure and fault, duration and Temporal, dispose, schema, collection, telemetry and capability, and for `tools/utils/sync.ts`.
---

# Use the local utility packages

## Reading boundary

Minimum: read this entrypoint and the linked shared software-quality contract.
Read a reference only when its decision is in scope. Stop when the package, its
vendored exports and the context that loads it are known; report any source you
could not read.

## Shared obligations

Read [software quality](../../guides/software-quality.md) before this
capability's work, and [applying standards](../../guides/applying-standards.md)
before domain work. This skill selects and verifies a utility package. The skill
that owns the change (`build-workflows`, `build-extensions`, `build-libraries`)
still owns its design and verdict.

## Utility authority

Read `use-kaiju-utils` for upstream contracts and the
[utility guide](../../../utils/README.md) for the local directory and its
revision. DeepScope uses complete package copies and resolves extension
imports through `@utils/*` workspace aliases.

1. Check the current caller, package manifest and narrowest public export.
2. Follow the utility guide to update a full package directory. Verify its
   provenance, workspace dependencies and reviewer build.
3. Use the historical sync instructions only to reproduce that earlier layout.

`@okikio/*` libraries are a separate ecosystem (DeepScope uses
`@okikio/observables` through the copied packages). Use `use-okikio` for
them. Use Kaiju Utils as the source for Kaiju utility capabilities.

## Procedure

1. Name the need in plain words, such as "bound matcher workers to two" or
   "save scan progress so a restarted background can resume it".
2. Find the source directory in the utility guide and read its package exports.
3. Check which extension context imports it: the content script imports no
   local utility package; a service worker cannot `import()` dynamically; matcher
   workers load only what the worker entry needs. Follow
   [adoption](references/adoption.md).
4. Import the narrowest public subpath, for example `@utils/scheduler/capacity`
   rather than `@utils/scheduler`.
5. Keep the package's ownership model: callers keep injected resources, a
   `Context` scopes lifetime and cancellation, and cleanup has one owner.
6. Prove the integration in DeepScope: types (`mise run check`), the main path,
   the rejection path and cleanup, and, for stores, private-tab memory-only use.

## Reference routing

- [packages.md](references/packages.md): the historical selective package map.
- [adoption.md](references/adoption.md): selecting a package and verifying its consumer.
- [workflows.md](references/workflows.md): context, task, activity, workflow,
  history, dispatch and the IndexedDB stores.

## Failure review

Watch for:

- a new generic utility where a complete local package already fits;
- an extension dependency that needs a private registry or packages token;
- a complete package whose source differs from its pinned upstream directory;
- an export used from Utils `main` that the copied package does not have;
- a whole-package import where a focused subpath is enough;
- a copied package pulled into the content script or a service-worker bundle
  that cannot load it;
- a library that configures LogTape or OpenTelemetry globally, which only the
  extension entrypoint may do;
- an in-memory queue or history presented as durable, or a durable store used
  for private-tab work.

## Completion gate

Do not call a utility integration complete until the import is a public subpath
of the copied package, the copy matches its pinned upstream directory, and
the consuming browser’s main and failure paths preserve the ownership and cleanup model.

## Kaiju projects

In a Kaiju project, the playbook says which procedure this work belongs to and what evidence it needs: [Platform readiness](../../../docs/kaiju/platforms/README.md), [Task prompts](../../../docs/kaiju/tasks/README.md).

## Resource navigation

The [complete resource index](references/resources.md) lists this capability's maintained detail. Use it only to
locate a decision-specific resource; it is not a reading checklist.
