# Public source builds and Kaiju Utils

## Decision

Include complete Kaiju Utils package directories for the extension's active
utility dependencies. Keep the upstream manifests and source unchanged and
resolve extension imports through local workspace aliases. The
[utility guide](../../utils/README.md) maps the callers to the source paths
and records how to update the copies.

DeepScope's Firefox source archive must rebuild with a frozen install and
without private registry credentials. Qualify a proposed dependency change
from the extracted archive as well as the regular checkout. Keep the exact
upstream revisions, notices, package exports and the actual consuming
browser behavior visible in review. A future move to published packages
depends on that same reviewer build.

Older selective copies and browser-specific utilities remain in the repository.
The historical `tools/utils/sync.ts` recipe records the older revision and
overlay. It refuses to overwrite a complete package directory.

## Separate wire and collection contracts

The extension RPC already uses the local Result envelope. Its failure
payload is a serializable `code`, `message` and optional `stack`. Portable
`AnalysisFailure` owns that data shape, while `messaging/failure.ts` owns the
extension's allowed codes and conversion policy. The upstream Failure
occurrence is an Error with a validated definition and its own encoding.
Replacing the payload would require a deliberate message, snapshot and replay
migration, not a file move.

Detection's mutable null-prototype dictionaries hold page-controlled keys.
The current Utils record constructors produce frozen snapshots and have
explicit validation and duplicate policies. Preserve the domain dictionary
while those contracts differ. Do not adopt an unused utility dependency or
replace a validated contract to make a dependency table look uniform.
