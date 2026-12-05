# Kaiju DeepScope

DeepScope helps you inspect which technologies a web page uses and see the
evidence behind each detection. It runs as a Manifest V3 browser extension for
Chrome, Firefox and Safari. Analysis runs on your device without an account
or a DeepScope server.

## Build and inspect your first page

From the checkout, install the pinned tools and dependencies, then build for
your browser. These commands use [Mise](https://mise.jdx.dev/) and the public
package registries configured in the checkout.

```sh
mise install
mise exec -- pnpm install --frozen-lockfile
mise run build chrome
```

| Browser | Load the local build |
| --- | --- |
| Chrome 144+ | Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select `.output/chrome-mv3`. See the [Chrome loading guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked). |
| Firefox 140+ on desktop | Run `mise run build firefox`. Open `about:debugging` → **This Firefox** → **Load Temporary Add-on** and select `.output/firefox-mv3/manifest.json`. Reload the add-on after rebuilding and load it again after restarting Firefox. See the [Firefox temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/). |
| Safari 18.4+ | Run `mise run build safari`. On macOS, `mise run safari-project` wraps that output in an unsigned Xcode app. Open the generated project in Xcode and run its host app, then enable DeepScope and grant website access in Safari. The [Safari packaging guide](tools/release/README.md#safari-xcode-projects) lists the packager and output requirements. |

These are the declared desktop browser minimums. Building an artifact verifies
that it can be produced. Use the
[verification workflow](docs/architecture/verification-workflow.md) for
what to exercise in an actual browser.

1. Open a normal website in an active tab, for example the
   [page used in the Chrome reviewer instructions](docs/release/chrome-web-store-test-instructions.md).
2. Click the Kaiju DeepScope toolbar icon. Chrome opens a side panel, Firefox
   uses a sidebar, and Safari opens a popup with a full-page option.
3. Open **Technologies** and select a result to see the evidence behind it.
   Use **Refresh** to run a fresh scan on the active page. **History** shows
   retained runs for comparison.

The browser grants website access so DeepScope can read page signals and
re-fetch selected same-origin resources for analysis. You can turn off
**Scan pages automatically** in DeepScope Settings and still inspect a page
manually. To block website access, change DeepScope's permissions in the
browser. The extension stores normalized results and redacted replay
information locally. See [Privacy notes](#privacy-notes) for what is collected
and how to clear it.

| If you see | What to try |
| --- | --- |
| Website access is off | Allow DeepScope to access the site in your browser's extension settings, reload the page and reopen DeepScope. In Firefox, find the control under **Add-ons and themes** → **DeepScope** → **Permissions**. |
| `UNSUPPORTED_URL` | Switch to a normal HTTP or HTTPS page. Browser settings and other restricted pages cannot be inspected. |
| `CONTENT_SCRIPT_UNAVAILABLE` | Reload the website with DeepScope enabled and website access granted, then choose **Refresh**. If it recurs on an ordinary page, open **Diagnostics** for the local report. |

## Current event flow

The background validates the panel's target tab, then combines content-script
observations with facts that need extension privileges. Indexed matching turns
those facts into evidence and candidate technologies. Graph refinement applies
their relationships before emitting `SiteAnalysis` and the replay trace.

The content script still owns the safe DOM scan because it is the context that can read the page. It returns normalized observations instead of exposing the old detector-ready page snapshot to the background. The background appends the facts that require extension privileges, including page-owned JavaScript globals, same-origin response headers, and bounded same-origin script or stylesheet text. Those observations are then matched by the indexed event pipeline.

Dirty observation refreshes do not merge final detection results. The background keeps the current event batch for the active side-panel session, appends late observer facts, deduplicates repeated observations, and reruns matching, evidence aggregation, graph refinement, and emission over the combined batch. If the background context loses memory, the refresh path recollects the current document rather than treating a late-only batch as complete.

## Current extension behavior

1. Automatic scanning is enabled by default. When an active HTTP/HTTPS page finishes loading, the background starts a fresh bounded analysis; activating an already-loaded tab uses snapshot-first recovery and scans only when no matching snapshot exists. The Settings page can disable these automatic starts.
2. The side panel owns the browser window that contains it, resolves that window's active tab, and asks the background to validate that exact `{ windowId, tabId }` target before requesting `mode: "snapshot-first"` analysis. The side-panel observation request uses `observe: "while-panel-open"`, so manual inspection still works when automatic scanning is disabled.
3. The background validates that the tab is inspectable and checks the exact visible-session snapshot first, then uses origin-level fallback metadata only when no exact snapshot is available. On a hit, the side panel renders stored normalized analysis and replay state immediately.
4. On an automatic page-load scan, snapshot miss, or manual refresh, the background runtime-injects the content script, collects an enriched observation batch, runs the event pipeline, stores the analysis and replay trace, and optionally starts observation.
5. While observation is active, the content script watches late-added scripts, stylesheet links, metadata, and resource timing entries within bounded policy limits.
6. The side panel follows live updates through storage revisions for the current visible session. Dirty sessions flush late observation batches and rerun the event pipeline over combined observations.
7. Closing the side panel unsubscribes the UI and requests a best-effort stop for its exact observation target. Content rejects a stale stop when a newer session owns the document. A remote stop failure is logged; it is not a guarantee of immediate cleanup.

The panel separates the reader's tasks:

| View | Purpose |
| --- | --- |
| Summary | Current page analysis, refresh and live observation status |
| Technologies | Detected technologies for the active tab |
| Technology detail | Evidence, version, confidence and explanation |
| History | Retained detector runs and same-page change comparison |
| Diagnostics | Extension contexts, interrupted work, durable crash journal and support report |
| Settings | Automatic scanning and local detector-data controls |

The Diagnostics view is also available as an independent extension options page so support data remains accessible when the detector UI or side-panel state is unhealthy.

## Messaging architecture

DeepScope uses WXT, TypeScript and Solid. The extension uses `comctx` to expose small typed RPC surfaces between the panel, background context and content script. The background API owns privileged orchestration such as tab validation, runtime injection, cache lookup, fresh analysis, replay storage, and observation-session control. The content API owns page-local observation capture and bounded observation sessions only. Detection logic does not run in the content script.

Chrome uses a service worker and an offscreen matcher host. Firefox and Safari
builds use background pages that can host dedicated matcher workers directly.
Executor selection checks the available `Worker` and `document` capabilities;
it does not infer them from the browser name.

`comctx` is used instead of raw `browser.runtime.sendMessage` and `browser.tabs.sendMessage` discriminated unions because each extension context can consume an explicit TypeScript interface while the adapters still route over normal Manifest V3 extension messaging. Runtime calls that cross into the content script are wrapped with a timeout so a missing or stale content script returns `CONTENT_SCRIPT_UNAVAILABLE` instead of leaving the side panel waiting indefinitely.

The current permission model supports both automatic and manual analysis:

- `host_permissions` for `http://*/*` and `https://*/*` allow automatic page-load analysis without requiring a toolbar click first.
- `activeTab` remains available for explicit toolbar-driven interaction and compatibility with the manual flow.
- `scripting` is used for runtime content-script injection and MAIN-world JavaScript-global probing.
- `storage` persists normalized analysis, redacted replay traces, privacy-safe matcher lifecycle summaries (no page URL; never for private tabs), the bounded diagnostic journal, and extension preferences. Small scheduler control records (hashed document identity, priority, claim state; no page content) live in the extension's IndexedDB.
- Chrome's `sidePanel` permission hosts a window-scoped analysis UI. The mounted panel follows active-tab changes in its own browser window instead of creating a different panel instance for each tab. Firefox uses its sidebar and Safari uses the popup/full-page surfaces.
- Chrome's `offscreen` permission provides the dedicated matcher host for its service worker. Background pages use their local worker executor without that permission.
- `clipboardWrite` is used only after the user presses **Copy report** on Diagnostics. The extension does not read clipboard contents.

## Manual QA checklist

Run the extension in Chrome and verify:

- With **Scan pages automatically** enabled, loading a normal `https://` page starts analysis before the side panel is opened.
- Open **Summary** and confirm the current analysis and observation state belong to the active tab. Open **History** and confirm retained runs remain separate from the live inspection.
- `chrome://extensions` returns `UNSUPPORTED_URL` and the side panel remains responsive.
- Browser/internal or PDF-like pages that do not run the content script do not hang the side panel.
- A page with no content-script response returns `CONTENT_SCRIPT_UNAVAILABLE`.
- Opening the side panel after an automatic scan renders the stored result immediately on **Technologies**; turning automatic scanning off leaves manual analysis and Refresh working.
- Pin the side panel, switch between two normal website tabs in the same window, and confirm the panel follows the newly active tab without reporting a missing active tab or retaining the previous tab's detections.
- Open a second browser window and confirm each mounted side panel follows only the active tab in its own window.
- Refresh bypasses cache, reruns event analysis, and starts a fresh observation session.
- Closing the side panel stops live UI updates, and clicking Stop observation stops the active observation session for the visible tab.
- Late-loaded signals on a supported page can trigger event analysis while the side panel stays open.
- Open a technology result and confirm raw evidence is available on its detail route instead of being repeated across every result row.
- Open **Diagnostics**, copy a report, and confirm it includes build identity, current extension contexts, recent context runs, matcher lifecycle state, and recent warnings/errors.
- Open the extension options page and confirm Diagnostics works without mounting the detector state owner.
- End a background context during non-terminal matcher work, then reopen the extension. Confirm the orphaned lifecycle record becomes `context-interrupted`, the previous matcher status is retained only as diagnostic history, and an exact still-open document is recollected as new recovery work instead of resuming the lost in-memory batch.
- Start analysis in one tab, then activate another tab. Confirm the first tab's analysis still finishes (activation changes priority, not lifetime).
- Dirty refresh does not append final results blindly. Existing and late observations are evaluated together, so `implies`, `requires`, and `excludes` are recalculated as one candidate graph.

## Tooling

This repo uses `mise` to pin project tools and `pnpm` for package scripts and dependency management.

Common commands:

```bash
mise install
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
mise run check
mise run build chrome
mise run zip firefox
mise run test
mise exec -- pnpm bench
mise exec -- pnpm bench:rules
mise exec -- pnpm bench:rules:gate
```

`bench:rules` profiles curated pass/fail samples plus generated miss cases across the registry. `bench:rules:gate` also enables generated structural pass cases, high-risk hydration miss scans, and failing budget checks through the rule-profile environment flags. Rule gates use the median of five warmed samples and retain the maximum sample only as diagnostics, so an isolated scheduler or garbage-collection pause does not masquerade as sustained regex cost. Use `KAIJU_DEEPSCOPE_RULE_BENCH_PASS_BUDGET_MS`, `KAIJU_DEEPSCOPE_RULE_BENCH_MISS_BUDGET_MS`, and `KAIJU_DEEPSCOPE_RULE_BENCH_REPORT_LIMIT` when a local machine needs different diagnostic thresholds.

You can also run package scripts directly with pnpm:

```bash
pnpm dev
pnpm build
pnpm zip
pnpm test
pnpm check:release
pnpm bench
pnpm bench:rules
pnpm bench:rules:gate
```

`pnpm compile` checks all portable and tool owners, then the extension, vendored Utils and root configuration. Native pnpm path filters select these packages. `pnpm build` checks extension types before WXT emits the default browser build. `pnpm build:chrome` selects Chrome. `pnpm check:release` runs TypeScript, the complete Vitest suite, then the Chrome WXT build. `pnpm zip:chrome` runs the extension package checks before packaging Chrome output. Run the root `pnpm compile` and `pnpm test:run` as well for a release candidate that changes portable packages or tools.

`pnpm validate:chrome-artifact` checks an existing `.output/chrome-mv3` build.
It inspects the registry and HTML surfaces, then opens the generated panel and
options pages in Chromium or Chrome for Testing. Set `CHROME_BIN` explicitly
when needed. It runs as the hosted **Chrome artifact smoke** job and fails if a
compatible browser cannot start. The local `build:chrome` and `check:release`
scripts remain separate from that browser check; the [CI guide](docs/ci.md)
describes the hosted executable and sandbox setup.

Inspect each affected browser's generated assets and run its actual extension
flows. The [verification workflow](docs/architecture/verification-workflow.md)
lists the output and browser scenarios. Record those results separately from
package commands and generated-page startup.

If you prefer `mise`, it keeps the repo's Node and pnpm versions aligned before you run the package scripts above.

## Project areas

| Path | Owner |
| --- | --- |
| `apps/extension/src/entrypoints/` | WXT browser composition |
| `apps/extension/src/app/panel/` | Mounted panel state and operations |
| `apps/extension/src/app/browser/` | Panel browser, RPC and persistence adapters |
| `apps/extension/src/app/model/` | Pure panel projections |
| `apps/extension/src/lib/` | Browser collection, scheduling, messaging, storage, diagnostics and worker hosts |
| `apps/extension/src/ui/` | Existing Zaidan primitives and the neutral Kaiju Design Input surface contract |
| `apps/extension/src/styles/` | Product styles and local input density/focus rules |
| `apps/extension/src/tests/` | Browser, UI, lifecycle and integration tests |
| `packages/dom/` | Portable selector planning, routing and matching |
| `packages/registry/` | Authoring types, schema, categories and technology catalog |
| `packages/detection/` | Portable detector, compiler and artifact contracts |
| `utils/` | Complete Kaiju Utils package copies, browser utilities and the legacy selective copy |
| `tools/{lint,utils,registry,release,verify}/` | Five declared private tool packages |
| `apps/extension/public/icons/` | Manifest icons |

See [source ownership](docs/architecture/source-layout.md) for the exact state
owners and [public source builds](docs/adr/01-public-source-builds.md) for the
current vendored-versus-published Utils decision. Portable packages use declared
export subpaths and never import the extension. Browser lifetime stays in the
extension; technology IDs, persisted keys and artifact names stay stable.

## Registry baseline

The bundled registry is generated from the declarative TypeScript technology tree under `packages/registry/catalog/` and exported through `packages/registry/index.ts`. Production now emits separate runtime products instead of making every extension context hydrate the complete detector graph:

- the background loads a rule-free runtime artifact with technology profiles, the collection plan, relationship edges, pattern counts, and compiler diagnostic count;
- dedicated matcher workers load matcher-only observation-kind shards containing only technology identity and rules for that kind;
- packaged regular expressions stay as source/flags data until routing admits a rule that actually needs semantic regex evaluation;
- Chrome's offscreen host streams each completed partition once and retains no second complete partition-result array.

Chrome's matcher workers and offscreen document use one 30-second idle lifecycle
owned by the offscreen host. On idle expiry, the host terminates the worker pool
and sends a lifecycle event that wakes the background to call
`offscreen.closeDocument()`. Firefox and Safari use the local background-page
worker owner. The 120-second queue and execution limits are separate stuck-work
deadlines, not additional idle timers.

## Privacy notes

Analysis is local-first. Automatic analysis of active HTTP/HTTPS pages is enabled by default and can be disabled from Settings; manual side-panel analysis remains available. The extension reads page-derived signals such as the current URL and hostname, DOM markers, metadata, resource URLs, cookie names, storage key names, selected header-derived signals, JavaScript global names, and bounded evidence snippets so it can explain technology detections. It does not send visited URLs, HTML, cookies, headers, replay traces, or detection results to a backend in the first release. Cached product data is limited to local detector snapshots, redacted evidence, replay summaries, and matcher lifecycle records. A separate bounded local diagnostic journal retains build/context/lifecycle/error information for support. Diagnostics and detector data can be cleared independently, and no diagnostic report is uploaded automatically.

Unsupported pages such as `chrome://` return a stable error instead of attempting analysis.
