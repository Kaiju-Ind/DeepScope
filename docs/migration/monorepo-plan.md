# DeepScope continuation and action list

## Active task: finish the review on existing PR #7

The user authorized the complete repository review, guidance adoption and
refactors, with changes saved to `integrate/cross-browser-runtime` in
[PR #7](https://github.com/Kaiju-Ind/DeepScope/pull/7). The published starting
point for this action list is `bd3bd5a1e21bb7471845f8239538e02832ca5f98`, tree
`9f99adf7222f7a81911a42a51914544f85487154`. `main` remains
`b3f4467ac13542dfba447499a92089a77a05c2bc`. The separate `fix/stress-green`
branch at `a5d97fba98566b7fd7e38dad8658c3be4b4b69e1` is unmerged; this record
does not declare either line canonical or authorize a merge, tag or store release.

The maintainer's goal is to trace a browser action through collection, matching,
persistence and the panel, with one explicit owner for each state and lifetime.
The [source map](../architecture/source-layout.md) describes the current code.
The [layout action list](source-layout-plan.md) records completed cuts and the
owners still requiring semantic review.

The supplied handbook is distribution 1.5.0 at
`7b299bb14a97fe33b6254c8206cdf491b3d7528d`. All 663 original installation paths
remain present: 650 are byte-identical and 13 retain project adaptations. The
extra extension guidance remains alongside them. These comparisons prove
installation provenance; they do not prove every implementation follows every
rule. Use the original skills and guides, the public-source-build
[Utils decision](../adr/01-public-source-builds.md), and the repository's own
contracts together. Read-only package access does not by itself decide a
published-package migration. The [.agents project record](../../.agents/project.md)
routes the current browser/release owners and review coverage without replacing those
original sources.

## Published work and its evidence

Nineteen coherent commits follow the original PR head `1f439b9c`. The recovered
workspace migration and each focused repair were saved as native binary patches
and exact bundles. The connected writer produced separate commit identities
with matching trees; its exact objects and patches were also preserved and read
back before each guarded, non-force update of PR #7. The published source is
remotely recoverable. The [historical record](history/monorepo.md) preserves the
earlier plan, original native identities, failed probes and recovered batch5 work.

| Owner or behavior | Implemented result |
| --- | --- |
| Workspace | `apps/extension`, portable DOM/registry/detection packages, vendored Utils and native tool packages have explicit owners and consumers. |
| Catalog | 8,173 TypeScript catalog paths were relocated with mapped imports and AST/data parity. This was not a JSON conversion or a semantic revalidation of every third-party fingerprint. |
| Messaging and schemas | Rejected comctx sends release their own listener while preserving concurrent calls and error identity; category lookup requires an own category entry. |
| Stress scenario | The former 962-line module has eight owners. Forty-eight moved functions and 1,024 selected replay actions were compared; denied initial-window attempts and post-action confirmation have separate repairs. |
| DOM fixtures | Every owned JSDOM closes through `finally`, including property iterations and registry chunks. This repairs lifetime ownership without claiming the cause of earlier host kills. |
| Chrome verification | Process/profile/HTTP, CDP requests and page reporting have separate owners. Startup errors retain stderr and process status; cancellation and cleanup have real-process regressions. |
| Hosted browser setup | The clean extraction directory is explicit. Chromium uses an executable-specific AppArmor user-namespace profile after protected-path checks, with its own sandbox and the host's global restriction retained. |
| Build imports and local fixtures | Explicit local imports replace automatic local export discovery while WXT presets remain. Pre-install tabs use the existing local fixture; real-site scenarios remain separate. |
| Release preparation | Collection protects resolved source/input owners, checks existing output ownership and stages replacements. Notes match complete literal versions; Firefox temporary extraction survives until the command settles, then is removed. |
| WebDriver verification | Native driver/log, complete protocol response and validated session owners protect partial acquisition and remote teardown. Both callers report after cleanup; cancellation does not skip known-session DELETE. |
| Safari project output | Fresh generation rejects existing destinations and input overlap, preserves native failure status/partial output and removes the redundant packaging entrypoint. |

[Hosted run 46149706037](https://github.com/Kaiju-Ind/DeepScope/actions/runs/46149706037)
checked out merge `f4849cde1cb3565b39cbfcca1b053cbe29bf77ce`, whose tree exactly
matches the preceding published `bd4cde53` tree `a541ab07`. Nine executed jobs passed: dependency
setup, workflow lint, types, tests, all three browser builds, Firefox add-on lint
and Chrome artifact smoke. Tests passed in 257 files with 1,867 cases and four
skips. Optional Safari Xcode generation was skipped.

Those nine jobs totalled 458 seconds of execution time. The interval from the
first job's start to the last job's completion was 163 seconds (13:27:32 to
13:30:15 UTC). These are actual job timestamps, not queue-inclusive wall time,
billing-rounded minutes or a measured improvement over another source state.

Chromium 158.0.8127.0 loaded the scoped profile, started DevTools and passed all
25 artifact, availability and generated-page assertions. The side panel and
options page had their expected root elements and no reported exceptions. This
establishes packaged-page startup; the full navigation, observation, private-tab,
cleanup and stress journeys remain separate acceptance work.

Earlier local compiler/test/build exits with SIGKILL remain recorded failures
with an unconfirmed host cause. Earlier hosted runs failed on the missing
extraction parent, missing DevTools startup, a reported unusable sandbox, and
the helper/version-drift attempt. The last helper guard did not print a stat,
so it did not establish a specific observed helper mode. Image source, explicit
ShellCheck probes and the successful scoped profile informed the final repair.
Those failures are preserved, not replaced by the later pass.

A separate fresh Firefox-source rebuild used source ZIP SHA-256
`ff1b13a48f899b323d98e02b1a18feb0b59df3e0fdbb9b3d9a6303c272380531`, the pinned
Node/pnpm tools, an empty package user configuration and a frozen offline install.
All 56 emitted files and the resulting ZIP matched the retained candidate;
the ZIP SHA-256 was `2f122a8c23327d9416165546b362a374a5cf76ef89df6cdd5e0030fb6b072800`.
That record used build identity `0.1.0+local`. It does not establish identical
bytes for every later commit or a network-isolated build. Five selected local
Firefox scenarios also passed with Firefox 161.0 and geckodriver 0.37.1. Full
stress and Safari runtime acceptance remain open.

## Published release preparation action list

The release defects affected a maintainer preparing a release. Native
disposable fixtures showed that `collect --out .` deleted source before failing,
and `--out .output` deleted its archive inputs. Notes for `0.1.0+build.1` were
missing, while a request for `0.1.0` incorrectly selected that suffixed section.
A failed inert Firefox submission retained exit 17 but leaked its extraction.
The actual checkout was never a destructive probe destination.

The selected contract protects the resolved source/input owners, accepts an
absent or empty destination or an intact checksum-described collection, and
stages every archive before replacing the previous candidate. A path denylist
alone would not prove ownership of external files; refusing every existing
directory would prevent a normal rerun. The documented external temporary-path
use and `.output/release` default remain supported. Parent aliases are resolved
before checking containment. Failed restoration retains both named candidates.
One command owns a destination at a time; two directory renames are not a
crash-atomic transaction.

The following six actions are complete for the published release batch. Their
local failures and subsequent exact-head hosted result remain distinct below.

1. Keep the existing CLI and Mise tasks; give collection ownership to
   `tools/release/collection.mjs`. Preserve public archive names and exact
   browser/source selection. Check unknown files, changed checksums, links,
   source/input aliases and partial copy/publication failure before replacement.
2. Match complete literal changelog versions with the pinned runtime's native
   `RegExp.escape`, including prerelease and build suffix boundaries. Preserve
   missing/empty-section status 3 for generated notes.
3. Retain the shell's Firefox extraction owner until unzip or submission
   settles, then remove it while preserving success/failure status. Exercise
   the actual task with inert adapters; do not submit to a store.
4. Discover the `release` Vitest project through the existing root configuration.
   Check strict types and JavaScript in the native release package. The first
   36 behavioral cases and the later 84 release/guidance/verify cases pass; the
   strict package check passes after correcting its initially exposed
   missing-argument types. The frozen release source, all release fixtures and
   actual callers have an independent review with no blocking finding. Preserve
   that scoped result separately from the unfinished whole-repository review.
5. Collect the real built browser archives into a fresh owned candidate and
   validate checksums and unchanged inputs. Run the full discovered test suite,
   guidance and workflow/shell lint. Preserve every passed, failed and skipped
   result with its source tree. No external release target is changed.
6. Review the complete frozen diff independently, save native and writer
   recoveries with full read-back, then update the existing PR with an exact
   expected-parent guard. Verify the new remote head and hosted merge tree.

The local 512 MiB aggregate passed 252 of 253 files and 1,805 cases, with four
skips; the remaining 17 DOM matcher cases hit the explicit V8 heap limit.
Isolated runs reproduce that limit on both clean `dfd1e73e` and the release
candidate. The extension, portable packages, Utils, lockfile and root test/runtime
configuration have identical Git objects in those two sources. A candidate run
with a process-only 1,536 MiB budget was separately killed after one case passed.
That SIGKILL has no established cause. The project limits and assertions remain
unchanged, and the local aggregate remains failed. The later exact-head hosted
release suite passed all 17 DOM matcher cases in 10,915 ms and every other
discovered owner. The workflow lint check also passes on that source.

Final scoped checks also passed: the release package's strict JavaScript/types
and syntax checks, ShellCheck 0.11.0 on all three changed release tasks, and all
15 guidance cases. The native Firefox zip task built the extension and emitted
a source archive with 9,104 entries. The collector then copied the actual four
browser/source archives; native checksum verification, ZIP CRC/path checks and
manifest versions passed, and all input bytes remained unchanged. The Firefox
extension ZIP still has SHA-256
`2f122a8c23327d9416165546b362a374a5cf76ef89df6cdd5e0030fb6b072800`.
These results validate preparation and packaged bytes; no release or store
submission occurred. The scoped source reviews found no blocking issue. The
published release head now has the hosted acceptance recorded above; the full
repository audit remains open.

## WebDriver ownership action list

The next native probes reproduced false readiness, invalid session/response
acceptance, a stalled response body, unhandled startup errors, lost late stderr,
and fixture or CLI setup/report failures that retained their native driver.
Safari also had an unbounded request outside the shared client. All probes used
disposable processes and loopback fixtures. The suspected inherited fixture
route was disproved with HTTP 404 and is closed, not a defect.

The selected repair keeps plain Node and the existing narrow WebDriver protocol
contract. Selenium's maintained driver-service and HTTP APIs were considered;
adopting them would also require migrating browser-specific commands and caller
lifetimes. It would not itself put fixture acquisition or report writing under
cleanup ownership. No runtime dependency or browser scenario marker changes.

1. Replace `tools/verify/webdriver.mjs` with `webdriver/driver.mjs`,
   `protocol.mjs` and `session.mjs`. The native driver owns startup, process
   events, its log descriptor and joined termination. The protocol owner bounds
   complete response bodies and validates envelopes; the session owns a valid
   identity, accepted timeout policy and bounded DELETE.
2. Preserve both 180-second script budgets, Firefox's 300-second navigation
   policy and Safari's 30-second policy, with five seconds for their responses.
   Startup, creation, metadata and cleanup have their own finite budgets. A
   canceled exchange does not prove that browser-side work stopped.
3. Protect every acquisition in the Firefox/Safari callers. Keep diagnostics,
   primary errors and cleanup errors, then write the report after disposal.
   Listen failures reject normally; fixture closure cancels delayed responses
   and joins handlers. Keep complete logs for diagnosis.
4. Cancel ordinary work independently of remote cleanup. Review caught an
   initial defect where immediate driver termination prevented known-session
   DELETE. A retained native red trace proves the omission; the corrected
   session and both actual CLI regressions observe DELETE before termination.
   Safari's known extension is also removed through the still-live driver.
5. Verify the native owners and actual callers. The type/syntax check and all
   78 verification cases in 12 files pass. Twenty-two unchanged helper/data
   ASTs, Firefox capabilities and both generated Safari probe scripts retain
   parity. The 16 baseline observations and the earlier test-fixture failure
   remain in recovery, alongside independent source reviews with no blocker.
6. Build and inspect the Firefox archive, then use a clean extraction for the
   real browser run. Firefox 161.0 and geckodriver 0.37.1 produced four passing
   asserted records and one informational pre-install observation in 19.979
   seconds. The extension ZIP retains the SHA-256 recorded above. The driver
   log and final result JSON are retained; this selection does not cover all
   scenarios, stress or Safari on macOS.
7. Reconcile the guidance and source archive, preserve native and writer
   recovery with full read-back, then guard the existing PR update against
   `6fa311d7`. These actions are complete: published head `bd4cde53` has the
   exact candidate tree and the hosted suite, types and builds recorded above.
   All 78 verification cases passed in that actual hosted checkout. The full
   native checkpoint, writer objects and current-head logs were independently
   saved and read back before continuing.

The Safari diagnostic worker, storage-probe keys and manual base-URL/control-page
flow remain open. The next bounded probes now reproduce an early probe-page race,
failed manual base selection, leaked diagnostic workers/storage and the panel
scenario closing its control page. A late probe page is the positive control;
all three actual CLI fixtures still clean up their known remote/native resources.
These are Linux process and controlled browser-adapter observations. A native driver fixture does not
prove that a real Safari browser or extension outside its process group was
removed. Keep those next owners and macOS acceptance separate from this repair.

## Safari project output action list

The native Bash task deleted disposable input, an input ancestor, an unrelated
existing output and input reached through a parent alias before the inert
packager failed. The literal `.` argument was refused by GNU `rm` before deletion;
that closed Linux observation does not establish BSD `rm` behavior on macOS.
The redundant `tools/verify/safari-package.sh` also passed forced overwrite to
the packager. It still existed at this starting snapshot, despite an earlier
recovery-note assumption that it had been removed.

The selected contract creates a new project. An Xcode project may contain
manual edits, so its name or generated structure cannot prove replacement
ownership. `tools/release/safari.mjs` requires an absent destination and an
existing parent, resolves parent aliases, and refuses overlap with the unpacked
input. The thin existing Mise task preserves its default paths, bundle identifier,
copying, Release configuration and unsigned-build arguments. It passes neither
recursive removal nor `--force`. Native failure status and partial output remain
available for inspection. Apple's [packager contract](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)
defines `--force` as overwrite; existing-project changes belong to its explicit
native workflow, outside this fresh-generation command.

1. Preserve the unchanged-source observations, full plan, source identities and
   independent Safari source review. The baseline checkpoint was independently
   saved and fully read back before the implementation.
2. Add actual-task regressions before changing behavior. Fourteen of the new
   16 cases fail against the original task; the two existing native failure
   status cases already pass. Preserve both the failed baseline and its source.
3. Delegate to the new owner, remove the duplicate ad-hoc script and migrate its
   live error/docs references. The source then passes strict release types and
   syntax, all 16 new cases and all 52 discovered release cases. Tests use real
   Bash/Node processes and inert Apple tools, with unchanged input assertions.
4. Reconcile project guidance, structure and this complete action list. Review
   the frozen source independently, preserve exact recovery and read it back,
   then update existing PR #7 with the actual expected-parent guard. This is
   complete at `bd3bd5a1`, with native commit `8bf458e2` retained separately.
   Both have exact tree `9f99adf7`; the complete 9,949-file source, evolving
   research/plans, patches, bundles and writer mapping were independently saved
   and fully read back before the guarded non-force update from `bd4cde53`.
5. Use the existing `ci:safari` opt-in for the actual macOS generation/build job.
   Its unsigned Xcode check is separate from a Safari browser session, signing
   or publication. [Run 46154111668](https://github.com/Kaiju-Ind/DeepScope/actions/runs/46154111668)
   checked merge `5fee062c566ffa45c78da980191ca09f54984397` with the exact
   `9f99adf7` tree. Nine jobs passed, including types, 258 test files with 1,883
   passing cases/four skips, all three builds and Chrome artifact smoke. The
   Mac job downloaded and extracted the Safari artifact but exited 72 before
   generation: its default Xcode 16.4 could not find the current packager.
6. Use the supported `xcode-27` image and select installed Xcode 27.1 explicitly
   through `DEVELOPER_DIR`. Print its native version and resolve the packager
   before generation; retain the same unsigned build, label trigger and read
   permissions. The [runner contract](../ci.md#runners) links the pinned image
   inventory and official generally-available image announcement. Workflow
   lint initially rejected this newly supported hosted label because the latest
   released actionlint 1.7.12 predates it. Declare only that exact official label
   in its documented configuration; all other label checks remain active.
   Independent review, recovery and the actual repaired-head Mac result must
   still establish this follow-up. No Safari browser result is implied.

The browser control-page, worker, storage and shared panel repairs are a separate
unpublished next capability. Preserve the accepted remote command budgets and
known-resource teardown while repairing those owners.

## Remaining semantic review and continuation

The earlier published ledger inventoried all 9,930 paths and reconciled 61
explicit full reads. The release reconciliation covered 9,940 paths and 89 full
reads. The published WebDriver reconciliation covers 9,948 paths and 104 explicit
full reads, including native process/protocol/session owners, all new fixtures,
both migrated callers and the original verification guidance. It records catalog parity, 380 application
syntax/local-binding checks and handbook hashes separately. Unreconciled reads are neither
credited as completed nor silently described as never read. Each new owner
needs a source/caller/error/lifetime/test/doc disposition before completion.
The Safari project continuation reconciles 112 full reads among 9,949 paths,
including the new native owner/tests, full current cross-browser plan, actual
verification workflow and applicable extension/project guidance. It preserves
the same separate catalog, application-syntax and handbook coverage categories.

See the [refactor sequence and qualification backlog](refactor-sequence.md) for
the stack structure, current task and public release gates. The steps here
record how the work follows the published WebDriver batch.

1. Finish Safari diagnostic-worker and storage-probe cleanup, the manual
   base-URL/control-page flow. Finish the packaging owner's independent review,
   guarded publication and actual macOS acceptance. Preserve
   actual remote budgets, known extension/session cleanup and primary errors.
   Run the affected native regressions and a real Safari selection on macOS.
2. The [background request tests](refactor-sequence.md#level-2--background-request-tests)
   now separate visible-tab identity, analysis requests, matcher publication
   and observation sessions. They share one runtime harness and teardown. Both
   test harnesses dropped the obsolete Registry limit mocks. The moved test
   declarations and deferred fixtures match the original source.
3. Review the remaining large detection, snapshot, observation, matcher, panel
   and test owners. Split by state and consumer responsibility, migrate every
   caller/export/comment and delete obsolete paths rather than add aliases.
4. Compare the complete vendored closure with the exact historical Utils base
   and overlay objects. Their authentic commit/tree receipts are recovered;
   a newer Utils branch is not a substitute. Retain the credential-free source
   build unless the recorded adoption decision changes with consumer evidence.
5. Run the full affected Chrome/Firefox journeys and stress scenario, plus
   Safari on macOS. Builds and generated-page startup do not replace private
   windows, observation, navigation, cleanup, clipboard or search/focus checks.
6. Reconcile every current document, original guidance adaptation and per-file
   coverage record. Compare the separate stress branch from its verified common
   ancestor before proposing integration. Keep divergence and failed evidence.

Resume by reading this record, the latest user instruction, actual branch,
index/worktree and running workflows. Do not replay historical patches or
commands merely because the [retained record](history/monorepo.md) mentions them.
Preserve meaningful unpushed changes before checks, serialize expensive native
gates, and save coherent batches to PR #7. The full restructure is still open
while these semantic and runtime actions remain unfinished.
