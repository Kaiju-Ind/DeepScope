# Release preparation

This private Node package owns release preparation. `archives.ts` reads the version from
`apps/extension/package.json`, verifies matching built manifests and collects
exactly one archive per requested browser. The collector uses `unzip` to read
the version from each staged browser ZIP and the Firefox source ZIP before it
updates the previous collection. Public archive names remain
`deepscope-<version>-<browser>.zip`; Firefox also includes the source archive.
`collection.ts` owns the destination and writes `SHA256SUMS` for the copied outputs.

Run from the repository root after the native WXT zip tasks:

```sh
node tools/release/archives.ts check-version v0.1.0
node tools/release/archives.ts collect --out /tmp/deepscope-release chrome firefox safari
```

Choose a candidate directory below `.output`, such as the native task's default
`.output/release`, or outside the checkout. The checkout, `.output` itself and
each unpacked browser build are protected. The collector resolves existing parent
aliases before checking ownership and refuses a symlink destination.

A destination may be absent, empty, or an intact previous collection containing
only the regular archive files listed in its matching `SHA256SUMS`. Extra files,
subdirectories, links or changed bytes cause a failure without replacement. Choose
a new candidate directory when the old one contains files you need to retain.

All copies and checksums are prepared in a temporary sibling directory first.
The old collection then moves aside while the new one takes its place. If that
move fails, the collector restores the previous collection. If restoration also
fails, the error names the directory containing `previous/` and `next/`; inspect
and retain both before recovering the desired candidate. A command interrupted
between the two renames can also leave that staging directory. One command must
own a destination at a time; this is not a crash-atomic filesystem transaction.

The `notes` command selects the complete literal changelog version, including
prerelease or build suffixes. Missing or empty sections exit with status 3 so the
workflow can request generated notes. Other failures exit nonzero with their cause.

These commands do not publish a release or upload to a browser store. The version
example must match the current app manifest. The separate Firefox store task owns
its temporary extraction until unzip or submission finishes, then removes it on
success or failure while retaining the command's exit status.

## Safari Xcode projects

After `mise run build safari`, run `mise run safari-project` on macOS. The
native owner, `safari.ts`, passes the copied extension resources to Apple's
packager and sets the generated project's macOS deployment target to 13.0 for
the app and extension. Safari 18.4, the minimum supported browser version,
shipped for macOS Ventura. The deployment setting is saved in the project
that the release owner opens for signing.

The command then builds Release with signing disabled. `--no-build` keeps the
configured project without compiling it. `--bundle-id` supplies the app
identifier. Store signing and submission remain separate owner actions.

The selected Xcode installation must provide the current command. Check it with
`xcodebuild -version` and `xcrun --find safari-web-extension-packager`. CI selects
Xcode 27.1 on GitHub's `xcode-27` image through `DEVELOPER_DIR`; the
[runner contract](../../docs/ci.md#runners) records the exact path and provenance.
The observed default Xcode 16.4 on `macos-15` lacks this tool. A missing tool or
failed generation is reported directly, with no forced overwrite or alternate
command retry.

The default destination is `.output/safari-xcode`. It must be absent and its
parent must exist. `--out /path/to/new-project` selects another destination.
The command resolves parent aliases and refuses an output inside the unpacked
extension. It does not erase an existing project, including an empty directory
or a symlink. Existing Xcode files may contain manual changes; inspect and retain
them before choosing a new output. A failed packager or build leaves its partial
output for diagnosis and returns the native failure status.

Apple documents `--force` as overwriting existing output. This command does not
pass it. See the [packager documentation](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)
for deliberate changes to an existing Xcode project. The generated project and
its `DerivedData` belong to this preparation command, while the input build stays
separate through `--copy-resources`.

`pnpm --filter ./tools/release --fail-if-no-match run check` checks strict types
for every authored TypeScript source and test. `mise run test --project release` exercises the
actual CLI and Bash tasks with disposable files and inert Apple/store adapters. Release
acceptance also requires source checks, output inspection, a clean source rebuild
and the relevant real-browser evidence. Linux adapters do not establish that
Xcode generates or builds a project on macOS.
