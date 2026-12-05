# DeepScope refactor continuation

## Level 1 · System and delivery

A person should be able to inspect the exact page they are viewing in Chrome,
Firefox or Safari, see the site technologies and their evidence, and recover
when access or a content script fails. The panel chooses a tab and window.
Background checks document identity and permissions, collects document-local
observations through content and privileged observations itself, schedules
matcher work, and publishes normalized results. The panel follows only its
visible document revision. Private windows keep analysis out of persistent
storage. A maintainer should be able to test these behaviors from a clean,
credential-free checkout and tell build proof from browser or store proof.

Base the continuation on the exact published PR #7 head, 56a5f367. Its source
build and unsigned Safari Xcode build passed hosted Verify 46156213358, along
with 1,883 tests and the 25 Chromium packaged-start checks. Treat those as
baseline evidence. Full running Safari, stress, and store acceptance are open.
Draft PRs #4 and #5 are exact ancestors. Drafts #2 and #3 diverged, so reuse
their surviving intent explicitly. Preserve the private stress branch and
handoff as recovery material. Keep a topical stack on the published head:

1. Safari verification lifecycle and shared panel cleanup. Prove fault
   handling with fake WebDriver and run real Safari on controlled fixtures.
2. Background request contract and harness. Remove verified dead helpers and
   mocks, then split test support from capability cases while preserving
   every meaningful assertion, mock and deferred lifetime. Integrate only
   reproduced navigation/injection fixes from the stress branch.
3. Detection and storage ownership. Split by actual reader/writer and
   scheduler/worker ownership. Use the existing public fields already consumed at
   the boundary. Preserve exact-tab behavior, old persisted data, optional
   additions, and private-tab disposal.
4. Panel and observation ownership. Trace snapshot-to-live revisions,
   navigation and close, permission failures, and default behavior through
   actual callers. Qualify search, clipboard and observation cleanup in the
   browser builds.
5. Public maintainer path. Compare exact historical vendored Utils sources,
   keep credential-free builds, explain how to inspect the three browsers,
   record full browser evidence, and document store packaging. Keep source
   paths and formatting separate from behavioral patches when that makes
   review easier. Keep the existing release workflow and tools as the
   deployment owner.

Aim for roughly 15–20 files per review when adjacent changes are necessary.
Qualify each slice against its actual base. Keep a smaller one when combining
it with an adjacent slice would mix different owners. Keep the reviewed
commit, tool versions, benchmark inputs, feature switches and artifact hash
with each result.

## Level 2 · Background request tests

The [background API tests](../../apps/extension/src/tests/messaging/background-api)
cover four owners. Start with `visible-tab.test.ts` for visible and pinned tab
identity, `analysis-requests.test.ts` for request results and cache hits,
`matcher-publication.test.ts` for ownership of queued work and durable
revisions, and `observation-session.test.ts` for recovery and targeted stop.

### Level 3 · Maintain a background API case

1. Recheck the affected runtime entry point and the [project test skill](../../.agents/skills/test-code/SKILL.md).
2. Put the case beside its observable response. The shared harness installs
   the browser and logging mocks, loads the real runtime, and restores the
   test environment after each case. Local deferred operations belong to the
   case that controls when work completes.
3. Run the four suites with
   `pnpm --filter @deepscope/extension test:run src/tests/messaging/background-api`.

## Level 2 · Background snapshot reads and writes

The panel can show stored results while a fresh analysis runs. The
[snapshot reader](../../apps/extension/src/lib/background/runtime/snapshots/read.ts)
looks up saved results and replay, builds the response for queued scans, and
rechecks the live tab after storage returns before restoring its badge. The
[publication owner](../../apps/extension/src/lib/background/runtime/snapshots/publish.ts)
serializes each session's writes and rechecks ownership after reading the
previous revision. A private result reaches the badge through this owner
without entering durable storage.

### Level 3 · Maintain the snapshot path

1. Recheck the snapshot read and write ports and the background runtime
   composition before moving any behavior between owners.
2. Trace snapshot-first analysis and observation refresh through the reader.
   Trace matcher progress and completion through the same write fence.
3. Run the background request suites. Check badge restoration when navigation
   or closure interrupts a stored read, the same-origin fallback, a deferred write, and the
   private-tab path.

## Level 2 · Background document targets

The [target owner](../../apps/extension/src/lib/background/runtime/target.ts)
builds the document and session identities used by analysis, content snapshots
and matcher publication. The tab owner checks these identities against the
browser. The observation session owner verifies the session and URL before
forwarding commands. Response projection in `output.ts` consumes these
identities without acquiring or validating a tab.

### Level 3 · Maintain a document or session target

1. Recheck the background request contract, workspace export boundaries and
   privacy rules before changing how a target is built or compared.
2. Exercise the real background API for visible, pinned and private tabs,
   including session mismatch, queued publication and content snapshots.

## Level 2 · Cold background startup

An active page can finish loading before the background adds its tab
listeners. After registration, the [listener owner](../../apps/extension/src/lib/background/listeners.ts)
checks the active tab in the last-focused window once. An already-complete
page takes the same snapshot-first path as tab activation. A loading tab
still uses its normal completion event, and the runtime revalidates the
selected tab before admitting analysis.

### Level 3 · Verify startup recovery

Run the background entrypoint and listener tests. In a fresh Chrome profile,
check detection on an already-loaded active fixture without reloading it.
Capture page completion and listener registration when diagnosing cold starts.

## Level 2 · Panel snapshot subscription

The panel listens at the origin until it knows the exact document session.
The [subscription owner](../../apps/extension/src/app/panel/snapshots/subscription.ts)
revokes the outgoing listener before removing it. A callback from that
listener cannot update the panel after narrowing, a tab reset or disposal.
The [snapshot projection](../../apps/extension/src/app/panel/snapshots/index.ts)
continues to select and apply stored revisions for the current tab.

### Level 3 · Maintain the panel listener

1. Recheck the panel ownership guide, the targeting owner and the browser
   storage event adapter.
2. Keep one listener for the mounted panel. Test delivery through the current
   listener and an older callback after tab replacement, exact-session
   narrowing and panel close.
3. Run the panel reset, storage snapshot, privacy and targeting cases. In
   the browser, verify a page's live results and their change after navigation.

## Level 2 · Safari verification lifecycle

Recheck the rules in [AGENTS.md](../../AGENTS.md), the [browser verification
guide](../../tools/verify/README.md), and the installed project skills for
planning, refactoring, extensions, behavior verification and pull requests.
The test source of truth is the native WebDriver fixture and its caller suite.

- safari.mjs owns CLI inputs, driver session, verification scenarios and
  disposition. A Safari control module owns matching a driver-visible handle
  to the exact extension URL and opening an unambiguous next surface.
- Automatic mode owns its copy, archive and installed extension. Save the
  pre-install handles before the extension can open its probe. Always validate
  exact extension URL scheme, authority, options path and marker, because
  unrelated tabs may also appear.
- Provide a known base URL only for an existing matching options page in the
  same driver-visible automation session. Skip install/reinstall/DELETE
  and write-heavy diagnostics for this mode. When the page is unavailable,
  show the automation boundary and supported automatic path. Apple's
  automation isolation excludes normal browsing windows. Verify real
  behavior before calling this a working fallback.
- The temporary Safari worker probe owns its timer and worker to settlement on
  responses, errors, cancellation via timeout, and dispatch failure. Preserve
  both worker modes and the href/origin diagnostic details.
- The storage probe owns per-run bounded test keys. After a write or read
  rejection, attempt cleanup before reporting. Preserve both the diagnostic
  outcome and cleanup failure. Run the write probe only when explicitly
  selected on the owned disposable install.
- The shared panel scenario owns a returned panel handle and must switch
  back to it for close after querying background state on the control page.
  Keep the WebDriver budgets and process cleanup behavior.

## Level 3 · First review tasks

1. Recheck the published commit, local dirty work, current tasks and skills.
   Verify fixtures still run through the actual two browser CLI entrypoints.
2. Add focused regressions for the panel handle and early/late discovery,
   invalid/wrong control URLs, missing driver-visible manual control, and
   worker/storage failure disposal. Use existing fake WebDriver and test
   contracts with real CLI or actual function boundaries. A fake proves
   sequencing, never real Safari execution.
3. Implement ownership changes using clear call-site inputs and outputs.
   Keep the existing verify result shape and report dates/tool versions.
4. Run tools/verify type and package test gates. Run source builds if disk
   permits. On real Safari/Technology Preview run the controlled
   preinstall/active-load/panel/reinstall selection, then storage explicitly.
   If a known native gate remains blocked, record the exact missing condition
   and continue independent higher-priority tasks.
5. Re-read the README as a maintainer with a working artifact and then
   without one. Each run should explain where report and log files land and
   what to do when Safari cannot see the control page.

## Backlog and release gates

- The recovered navigation and injection cases have focused regressions for
  same-document navigation, exact stale snapshots, shared transient retry,
  permission refusal and cancellation. The local branch's work in progress
  on foreign-page promise diagnostics still needs a browser reproduction and
  a separate review.
- Safari Technology Preview 27.0 installed the artifact and reached its
  control page. Both worker variants fetched the registry shard over its
  extension URL. The script that lists fixture tabs reached the 180-second
  deadline, followed by the bounded extension/session cleanup attempts.
  The verifier now reports fixture discovery separately and gives the tab
  query a 12-second Safari script deadline. Its caller fixture exercises the
  timeout and teardown sequence. Real Safari panel and reinstall are pending.
  Stable Safari reported the owner must enable Allow Remote Automation.
- Check real Chrome, Firefox and Safari for navigation, observation,
  private tabs, popup/panel, permission failure and cleanup. Record the
  browser version, exact artifact and scenario selection. Record an exact
  failure if a browser or an owner-only setting is unavailable.
- For matcher refactors, compare the same Registry artifact, detection
  rules, workloads and switches before and after. Pair correctness
  results with timing and memory data.
- Confirm an explicit project license and upstream rights before representing
  the public repository as open source. Resolve the exact origin and terms
  for Wappalyzer-derived Registry definitions and decide how the American
  Kestrel logo font ships under its accompanying terms.
- Decisions that only document old repository names or add new release
  automation can wait until the supported build and user journeys are
  qualified.

## Deployment evidence

Existing release ownership is .github/workflows/release.yml and tools/release.
Chrome uses Web Store API after initial listing setup. Firefox uses Mozilla
AMO signing for listed or unlisted builds. Safari packages and submits an
app/extension through App Store Connect after signing, with native unsigned
compilation as the existing CI gate. Retain existing GitHub artifact and
OCI mechanics. There is no service deployment in this workload.

- [Current integration PR](https://github.com/Kaiju-Ind/DeepScope/pull/7)
- [Hosted verification of the starting checkout](https://github.com/Kaiju-Ind/DeepScope/actions/runs/46156213358)
- [Apple Safari WebDriver isolation](https://developer.apple.com/documentation/webkit/about-webdriver-for-safari)
- [Apple Safari extension distribution](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect)
- [Chrome Web Store API](https://developer.chrome.com/docs/webstore/api)
- [Mozilla web-ext signing options](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign)
