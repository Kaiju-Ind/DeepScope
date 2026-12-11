# DeepScope CI

Two entry workflows live in `.github/workflows/`. They share the callable
`checks.yml`, `browser.yml` and `release-build.yml` workflows:

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| `verify.yml` (**Verify**) | every pull request, pushes to `main`, manual | type checks, the full Vitest suite, Chrome/Firefox/Safari builds, Chrome artifact smoke, Firefox add-on lint, workflow lint |
| `release.yml` (**Release**) | `v*` tags, manual dry run | release archives, `SHA256SUMS`, provenance, GitHub Release, ghcr.io; see [release/README.md](release/README.md) |

Both call the same Mise tasks a developer runs locally, so a CI failure can be
reproduced with the command shown in the failing step.

## Local commands

Tools are pinned in the root `mise.toml` (Node, pnpm). Task files under
`.mise/tasks/` are thin wrappers that pass arguments to the package scripts or
native tools; the root `package.json` scripts stay the owner of what "compile"
and "test" mean, delegating to `apps/extension` (`@deepscope/extension`) where
the app owns the command.

| Command | Runs |
| --- | --- |
| `mise run check` | `pnpm run compile`: four independent compiler owners run concurrently: packages/tools, extension, vendored utilities and root config |
| `mise run test [vitest args]` | `pnpm run test:run` — Vitest discovers every test through the projects in the root `vitest.config.ts` (`apps/extension` contributes `extension (runtime)` and `extension (ui)`) |
| `mise run build <chrome\|firefox\|safari>` | `wxt build -b <browser> --mv3` in `apps/extension`, into the root `.output/<browser>-mv3` |
| `mise run zip <chrome\|firefox\|safari>` | `wxt zip -b <browser> --mv3`; Firefox also writes a sources zip |
| `mise run lint:firefox [dir]` | Mozilla `web-ext lint` on an unpacked Firefox build |
| `mise run lint:workflows` | Jactionlint with pinned ShellCheck, and `zizmor --offline` concurrently on `.github/` |
| `mise run prepare:chromium` | hosted Ubuntu only: verify the selected Chromium path and load its AppArmor user-namespace profile |
| `mise run release:archives [browsers]` | zips each browser, then writes release-named archives and `SHA256SUMS` to `.output/release` |
| `mise run release:check-version <tag>` | fails unless the tag equals the `apps/extension/package.json` version |
| `mise run safari-project` | macOS only: wraps the Safari build in an Xcode project and builds it unsigned |
| `pnpm run validate:chrome-artifact` | reads the built Chrome files and opens the generated panel and options pages in Chromium or Chrome for Testing |

`--mv3` is passed explicitly because WXT 0.21 builds Firefox and Safari as MV2
unless `wxt.config.ts` sets `manifestVersion: 3`. It is harmless once it does.

No task lists individual test, source or benchmark files. A new test under
`apps/extension/src/tests/` is picked up by Vitest without editing any task or workflow.

## Verify workflow

The source checks, two native Vitest shards, workflow lint and three browser
jobs start independently. Every consumer completes its own frozen install
before using the workspace. A cache writer never delays other jobs.

```mermaid
flowchart TD
  source["Source checks and two test shards"] --> gate["Verify passed"]
  policy["Workflow syntax and policy"] --> gate
  chrome["Chrome build and runtime inspection"] --> gate
  firefox["Firefox build and add-on lint"] --> gate
  safari["Safari build"] --> xcode["Optional Xcode package"]
  safari --> gate
  xcode --> gate
```

Each browser job builds, extracts and validates its own archive before uploading
it as `extension-<browser>`, retained for seven days. Chrome starts the generated
pages using `CHROME_BIN=/usr/bin/chromium` and reports startup and cleanup
failures. Firefox runs Mozilla `web-ext lint` on the exact extracted archive.
These consumers no longer download an artifact into a second dependency install.
Release jobs build fresh archives from the tag.

On a native PR stack, source checks and tests run for every layer. Browser builds
run at the tip, against the cumulative stack, and for unstacked PRs. Missing
stack metadata selects full coverage. Pushes to `main` and manual runs also
select all browsers. The `ci:safari` PR label or manual `safari-xcode` input adds
unsigned Xcode packaging; an explicit label also builds Safari on a lower layer.
That job needs only the Safari producer. It neither launches Safari nor publishes.

Jactionlint 2.4.0 uses ShellCheck 0.11.0 while zizmor 1.32.0 runs independently.
The task waits for both validators and preserves failure if either fails. The
existing verified `xcode-27` runner contract remains unchanged. `Verify passed`
waits for every selected result and prints each result before deciding success.
Source or policy failure, a browser failure, or cancellation fails that gate.
Conditional lower-layer browser skips and an unrequested Xcode check are expected.

Every job has a timeout, every action is pinned to a full commit SHA with its
version in a comment, and every checkout uses `persist-credentials: false`. The
workflow token is `contents: read` throughout.

### Runners

Most jobs use GitHub-hosted `ubuntu-24.04`; the optional Xcode job uses
`xcode-27` with `DEVELOPER_DIR=/Applications/Xcode_27.1.app/Contents/Developer`.
GitHub's [Xcode 27 image is generally available](https://github.blog/changelog/2026-10-15-xcode-27-runner-image-generally-available/).
Its [verified software inventory](https://github.com/actions/runner-images/blob/1ede08b87c78b9a8871f4761a20f9b5fd94796c4/images/macos/xcode-27-arm64-Readme.md)
includes Xcode 27.1 at that path. The image itself remains a maintained runner
label; each job records its actual image version. The explicit developer path
keeps both native commands on the selected Xcode installation through Apple's
documented [temporary developer-directory selection](https://developer.apple.com/documentation/xcode/configuring-command-line-tools-settings).

The first opted-in run on `macos-15` selected Xcode 16.4 and exited 72 because
`xcrun` could not find the current packager. This was a tool-selection failure
before generation. Apple documents that the command was previously named
[`safari-web-extension-converter`](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari).
The workflow uses the current command and verifies its presence; it does not
retry another command name after a packaging failure.

[Standard GitHub-hosted runners are free for public repositories](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
The old fixed macOS billing multiplier does not describe this public
repository's standard runners. The previous workflow used
Ubicloud's `ubicloud-standard-2`; to return to it, change the reviewed `runs-on` values in
`checks.yml` and `browser.yml` (release jobs should stay GitHub-hosted so provenance does not
name a third-party runner).

The [Ubuntu image installs both branded Chrome and Chromium](https://github.com/actions/runner-images/blob/main/images/ubuntu/scripts/build/install-google-chrome.sh),
but its default `CHROME_BIN` points to branded Chrome. Chrome 137 removed
[`--load-extension` support from branded builds](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY).
Chromium and Chrome for Testing retain that development flag. The smoke job
therefore selects the image's Chromium explicitly. Its version follows the
hosted image and is recorded in each run; it is not a separately pinned browser
release. Local runs must select a supported executable in the same way.

Ubuntu restricts unprivileged user namespaces. Before validation,
`mise run prepare:chromium` loads one AppArmor profile that grants `userns` to
`/usr/local/share/chromium/chrome-linux/chrome`, following
[Chromium's executable-specific configuration](https://github.com/chromium/chromium/blob/158.0.8127.0/docs/security/apparmor-userns-restrictions.md).
The task requires `CHROME_BIN` to resolve to this exact path and checks that the
executable and every parent directory belong to root and cannot be written by
the runner. It prints their ownership and modes before loading the profile.
An unexpected or writable installation fails before any host policy change.

The profile is a specific exception to Ubuntu's user-namespace restriction;
the global restriction stays enabled. Chromium runs as the ordinary hosted
user and applies its own namespace and seccomp sandbox. The task loads only
this profile into the ephemeral runner. It does not download browser code,
change executable permissions, or disable the browser sandbox. The subsequent
smoke check must establish actual startup and generated-page behavior.

The earlier SUID-helper attempt failed before launch in
[run 46135269877](https://github.com/Kaiju-Ind/DeepScope/actions/runs/46135269877).
The exact image's [system setup](https://github.com/actions/runner-images/blob/ubuntu24/20261122.23/images/ubuntu/scripts/build/configure-system.sh)
makes `/opt` writable, so the helper under `/opt/google/chrome` is not a suitable
privileged installation to reuse. The current task does not grant it SUID
permissions or copy it into a privileged execution path.

### Concurrency

Automatic runs cancel an outdated run for the same PR or branch. Independent
checks use native `pnpm --parallel --no-bail`, and Vitest matrices set
`fail-fast: false`, so a failing peer does not hide the other results. Manual runs
are grouped by commit SHA and never cancel a build that already started.

## Dependency caching

Cache layers and their owners:

| Layer | Owner | Written by | Read by |
| --- | --- | --- | --- |
| Node/pnpm binaries | `jdx/mise-action` | source type-check job on trusted refs | verification consumers |
| pnpm download store (`$RUNNER_TEMP/pnpm-store`) | `actions/cache` save/restore | successful source type-check job on trusted refs | verification consumers |
| `node_modules`, WXT output, test results | not cached | — | — |
| release archives | release workflow artifact | release `build` job | later release jobs |

The pnpm key is `deepscope-pnpm-v2-<os>-<arch>-<node>-<pnpm>-<hash of mise.toml,
mise.lock, pnpm-lock.yaml, pnpm-workspace.yaml and every workspace package.json>`. The source type-check job
recomputes it after a successful install and saves only a miss whose inputs did
not change. A cache failure never skips the frozen install.

**Trusted writers** (`TRUSTED_CACHE_WRITER` in `checks.yml`): pushes to `main`
or a protected branch, same-repository non-fork PR merge refs, and manual runs
on branches. Fork PRs read caches but never write them. GitHub scopes PR caches
to the PR's merge ref, so a PR cannot write a cache that `main` or a tag reads.
The release workflow goes further and restores **no** cache at all: it installs
cold from the lockfile so nothing a PR run produced can reach a published
archive.

A cache hit is not evidence that a test or build ran; each job executes its
command every time. Each build produces fresh WXT output from its checkout.
`wxt.config.ts` derives the diagnostic build identity from the package version
and source commit, and fonts come from pinned workspace dependencies.

### Checkout preparation

`prepare:workspace` declares package manifests, the lockfile, WXT configuration
and the authored WXT/catalog inputs as sources. Its outputs are the pnpm
installation metadata, generated WXT TypeScript configuration and registry source
bundle. A missing declared output or changed source reruns preparation. Checks
and tests do not cache their exit status and still execute when selected.

Preparation, `build` and `zip` share Mise's checkout-local `deepscope-wxt` lock.
Two independent browser producers run concurrently in separate CI checkouts.
Within one checkout, writers wait for each other because WXT rewrites shared
`.wxt` and output state. Each consumer depends on preparation, so installing
packages cannot race its build. The local `release:archives` command intentionally
builds browsers one at a time in that shared checkout; CI uses isolated producers.

### Native task-cache experiment (November 2026)

Mise stored a 546-byte type-check result in one run and restored it in the
next, but still reported `cache miss` and re-ran `tsc --noEmit` (Actions run
42711392941 on the former private repository). The result cache was removed.
Keep type checks executing on every PR update until the WXT-generated input
closure gives a stable key and a measured saving.

## Required checks and branch settings

Require **Verify passed** in the branch rule. It aggregates source checks, both
test shards, workflow lint, selected browser validation and requested Xcode
packaging. The individual names identify their stage, owner and shard. Rules
that name the former `Type checks`, `Tests`, `Build (...)`, `Firefox add-on lint`
or `Chrome artifact smoke` jobs need an explicit settings update after the new
gate has reported on the PR; repository source changes do not update rulesets.

## Dependency updates

`renovate.json` is self-contained (the repository is public and cannot extend a
private preset):

- `config:best-practices`, which pins GitHub Actions and Docker digests;
- one grouped PR for minor, patch, pin and digest updates, scheduled early
  Monday (UTC), plus monthly lock-file maintenance;
- `minimumReleaseAge: 3 days` for ordinary updates;
- vulnerability fixes (GitHub and OSV advisories) open immediately, outside the
  schedule and without the release-age wait, labelled `security`;
- the Solid 2 major is held back until its UI dependencies support it;
- custom managers update the tool versions pinned inside `.mise/tasks/*`
  (`#MISE tools={...}`) and the Mise version passed to `jdx/mise-action`.

## Timing

The [active migration record](migration/monorepo-plan.md) records an identified
successful hosted run with actual job timestamps, elapsed wall time and summed
executed-job duration. These measure one source/tool/cache condition; they are
not a general performance guarantee or billing-rounded usage. Compare the same
conditions and retain failed runs before changing the job split or adding caches.

The prior successful Verify run [47531921759](https://github.com/Kaiju-Ind/DeepScope/actions/runs/47531921759)
took 184 seconds at `4647e9bb754f8523c678eddf4e12d099cc7cdab3`. Its preparation
job took 44 seconds before the test job could start; that test job took 134
seconds, including 35 seconds of setup and 91 seconds of tests. This revision
removes the initial barrier and splits test files into two native shards. Those
changes shorten the dependency path; they do not establish a measured duration
for the new workflow. Compare its successful and failed hosted runs before
changing runner size or adding cache transfers. Source checks, test shards and browser
producers now stop after three minutes. The observed jobs all completed within
that limit, including the former unsharded test job. Optional Xcode packaging
retains thirty minutes. The aggregate and release-identity jobs
use two minutes. Test shards each use two workers. Package checks use at most
four concurrent workspace processes alongside the other three compiler owners.
The root compile command selects the root explicitly before starting its four
script families; pnpm otherwise excludes that script owner in parallel mode.
Release identity, source and browser checks start together. Collection and every
publication still require the validated release identity and successful producers.
Each shard uploads its native discovered-file list and JSON test report. The
required result job compares both discovery lists and requires their file list to
equal the sorted executed files from both shards. Missing or duplicate execution,
a missing report, or mismatched discovery fails verification. Release collection
performs the same comparison before any artifact can be published.
