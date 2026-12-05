# Utility sources and runnable artifacts

The extension's `@utils/*` dependencies resolve to local workspace packages.
Use the [utility guide](../../../utils/README.md) to find the caller, complete
source directory, licensing and pinned revision. Keep future package updates
as complete directory copies. The [historical selective copy](../../../utils/README.md#historical-selective-copy)
records where to recover the old sync and its output.

A cold `pnpm install --frozen-lockfile` must succeed without a private registry
credential. For a utility or lockfile change, exercise the consuming browser
behavior and rebuild the Firefox source archive from an extracted copy.
Record the build commit and the artifact checksums.

The release produces one ZIP per browser, the Firefox source ZIP and
`SHA256SUMS`. See [GitHub Releases and ghcr](06-github.md). Build output
(`.output/`) and WXT's generated files (`.wxt/`) are excluded from source control.
