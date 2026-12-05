import { describe, expect, it, vi } from 'vitest';

import type { ObservationBatch } from '@deepscope/detection/observations';
import { makeDetectionReplayTrace } from '@deepscope/detection/testing/fixtures';

import type * as observe from '../../../lib/content/observe/index.ts';
import type { ContentApi } from '../../../lib/messaging/index.ts';
import { OBSERVATION_DIRTY_NOTIFICATION_TYPE } from '../../../lib/messaging/observation-notifications.ts';
import { CONTENT_SCRIPT_BUSY_LIMIT_MS, CONTENT_SCRIPT_TIMEOUT_MS } from '../../../lib/messaging/rpc.ts';
import { ok, type ExtensionResult } from '../../../lib/messaging/result.ts';
import { createDetectionStorageHash } from '../../../lib/storage/contracts.ts';
import {
	HTTP_TAB,
	VISIBLE_TAB_TARGET,
	makeAnalysis,
	makeDetectionSnapshotFromAnalysis,
	makeObservationBatch,
	makeSignals,
	makeSourceEnrichmentCollectionPlan,
	terminalSnapshots,
} from './fixtures.ts';
import { configureBackgroundApiTests, loadBackgroundApi, loadBackgroundApiHarness } from './harness.ts';

configureBackgroundApiTests();

describe('background analysis requests', { concurrent: false }, () => {
	it.each([false, true])('keeps collection failure details within tab privacy: %s', async (incognito) => {
		const message = 'Collection failed for https://failure.example/private/page';
		const collectObservationBatch = vi.fn(async (_input: Parameters<ContentApi['collectObservationBatch']>[0]) => {
			throw new Error(message);
		});
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, incognito }, contentApi: { collectObservationBatch } });
		await expect(harness.api.analyzeVisibleTab({ target: { ...VISIBLE_TAB_TARGET, incognito }, mode: 'refresh', observe: 'none' }))
			.resolves.toMatchObject({ ok: false, failure: { message } });
		expect(collectObservationBatch).toHaveBeenCalledOnce();
		const failure = harness.mocks.logEvent.mock.calls.find(([event]) => event === 'collect-observation-batch-failed')?.[1];
		const timing = harness.mocks.timingDebug.mock.calls.map(([, details]) => details)
			.find((details) => details.span === 'collector.content-rpc.collect-observation-batch');
		if (incognito) {
			expect(failure).toMatchObject({ tabId: 7, errorType: 'Error' });
			expect(timing).toMatchObject({ tabId: 7, failed: true, errorType: 'Error' });
			expect(JSON.stringify([failure, timing])).not.toContain('example');
		} else {
			expect(failure).toMatchObject({ hostname: 'example.com', message });
			expect(timing).toMatchObject({ hostname: 'example.com', message });
		}
	});

	it.each([false, true])('keeps successful analysis summaries within tab privacy: %s', async (incognito) => {
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, incognito } });
		await expect(harness.api.analyzeVisibleTab({ target: { ...VISIBLE_TAB_TARGET, incognito }, mode: 'refresh', observe: 'none' }))
			.resolves.toMatchObject({ ok: true });
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith('analysis-queued-persist-complete', expect.anything()));
		if (incognito) {
			expect(harness.mocks.logAnalysisSummary).not.toHaveBeenCalled();
		} else {
			expect(harness.mocks.logAnalysisSummary).toHaveBeenCalledWith(expect.objectContaining({ hostname: 'example.com' }));
		}
		// Private results are never stored, but the badge still shows them for this tab.
		expect(harness.mocks.setBadge).toHaveBeenCalledWith(7, expect.any(Number), undefined);
	});

	it.each([false, true])('keeps scheduled refresh failures within sender tab privacy: %s', async (incognito) => {
		vi.useFakeTimers();
		const message = 'Observer status failed for https://failure.example/private/page';
		const getObservationSessionState = vi.fn(async () => { throw new Error(message); });
		const tab = { ...HTTP_TAB, incognito };
		const harness = await loadBackgroundApiHarness({ tab, contentApi: { getObservationSessionState } });
		harness.runtime.handleRuntimeMessage({
			type: OBSERVATION_DIRTY_NOTIFICATION_TYPE,
			sessionId: 'session-1',
			expectedUrl: tab.url,
			observedAt: Date.now(),
			pendingMutationCount: 1,
		}, { tab });
		await vi.advanceTimersByTimeAsync(250);
		const failure = harness.mocks.logEvent.mock.calls.find(([event]) => event === 'observation-refresh-background-failed')?.[1];
		expect(failure).toMatchObject({ tabId: 7, sessionId: 'session-1', code: 'CONTENT_SCRIPT_UNAVAILABLE' });
		if (incognito) {
			expect(JSON.stringify(harness.mocks.logEvent.mock.calls)).not.toContain('example');
		} else {
			expect(failure).toMatchObject({ hostname: 'example.com', message });
		}
	});

	it('returns NO_ACTIVE_TAB when there is no selected tab', async () => {
		const api = await loadBackgroundApi({ tab: null });

		await expect(
			api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'while-panel-open' }),
		).resolves.toMatchObject({
			ok: false,
			failure: {
				code: 'NO_ACTIVE_TAB',
			},
		});
	});

	it('rejects analysis after the target tab moves to another browser window', async () => {
		const api = await loadBackgroundApi({ tab: { ...HTTP_TAB, windowId: 4 } });

		await expect(
			api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'while-panel-open' }),
		).resolves.toMatchObject({
			ok: false,
			failure: { code: 'NO_ACTIVE_TAB' },
		});
	});

	it('gives browser-neutral recovery steps when site access is off and the browser hides the URL', async () => {
		const api = await loadBackgroundApi({ tab: { ...HTTP_TAB, url: undefined }, siteAccess: false });

		const identity = await api.getVisibleTabIdentity({ tabId: 7, windowId: 3 });

		expect(identity).toMatchObject({
			ok: false,
			failure: {
				code: 'PERMISSION_DENIED',
				message: expect.stringMatching(/DeepScope in your browser's extension settings, allow website access, then reload the page/),
			},
		});
		if (!identity.ok) expect(identity.failure.message).not.toMatch(/Firefox|Chrome/);
	});

	it('returns NO_ACTIVE_TAB when the URL is missing and site access is granted', async () => {
		const api = await loadBackgroundApi({ tab: { ...HTTP_TAB, url: undefined }, siteAccess: true });

		await expect(api.getVisibleTabIdentity({ tabId: 7, windowId: 3 }))
			.resolves.toMatchObject({ ok: false, failure: { code: 'NO_ACTIVE_TAB' } });
	});

	it('returns NO_ACTIVE_TAB when the URL is missing and the permission check rejects', async () => {
		const api = await loadBackgroundApi({ tab: { ...HTTP_TAB, url: undefined } });
		const { browser } = await import('wxt/browser');
		vi.mocked(browser.permissions.contains).mockRejectedValueOnce(new Error('Permission API unavailable'));

		await expect(api.getVisibleTabIdentity({ tabId: 7, windowId: 3 }))
			.resolves.toMatchObject({ ok: false, failure: { code: 'NO_ACTIVE_TAB' } });
	});

	it('returns UNSUPPORTED_URL before contacting the content script', async () => {
		const collectObservationBatch = vi.fn(async (_input: unknown) => ok({ batch: makeObservationBatch() }));
		const api = await loadBackgroundApi({
			tab: { id: 7, windowId: 3, url: 'chrome://extensions' },
			contentApi: { collectObservationBatch },
		});

		await expect(
			api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'while-panel-open' }),
		).resolves.toMatchObject({
			ok: false,
			failure: {
				code: 'UNSUPPORTED_URL',
			},
		});
		expect(collectObservationBatch).not.toHaveBeenCalled();
	});

	it('returns CONTENT_SCRIPT_UNAVAILABLE when content-script RPC rejects', async () => {
		const api = await loadBackgroundApi({
			tab: HTTP_TAB,
			contentApi: {
				collectObservationBatch: vi.fn(async () => {
					throw new Error('Could not establish connection. Receiving end does not exist.');
				}),
			},
		});

		await expect(
			api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' }),
		).resolves.toMatchObject({
			ok: false,
			failure: {
				code: 'CONTENT_SCRIPT_UNAVAILABLE',
				message: 'Could not establish connection. Receiving end does not exist.',
			},
		});
	});

	// A script that answered every liveness probe is busy, not missing; the
	// panel used to say "unavailable" for both.
	it('returns CONTENT_SCRIPT_BUSY when a live content script stays busy past the cap', async () => {
		vi.useFakeTimers();
		const api = await loadBackgroundApi({
			tab: HTTP_TAB,
			contentApi: {
				collectObservationBatch: vi.fn(() => new Promise<ExtensionResult<{ batch: ObservationBatch }>>(() => undefined)),
			},
		});

		const result = api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' });
		await vi.advanceTimersByTimeAsync(CONTENT_SCRIPT_BUSY_LIMIT_MS);

		await expect(result).resolves.toMatchObject({
			ok: false,
			failure: { code: 'CONTENT_SCRIPT_BUSY' },
		});
	});

	it('returns CONTENT_SCRIPT_UNAVAILABLE at the quiet timeout when the content script stops answering', async () => {
		vi.useFakeTimers();
		// The page goes away while the collection request is outstanding.
		let collecting = false;
		const api = await loadBackgroundApi({
			tab: HTTP_TAB,
			contentApi: {
				getObservationSessionState: vi.fn(async () => {
					if (collecting) throw new Error('Could not establish connection. Receiving end does not exist.');
					return ok({ status: 'idle' } as observe.StateType);
				}),
				collectObservationBatch: vi.fn(() => {
					collecting = true;
					return new Promise<ExtensionResult<{ batch: ObservationBatch }>>(() => undefined);
				}),
			},
		});

		const result = api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' });
		await vi.advanceTimersByTimeAsync(CONTENT_SCRIPT_TIMEOUT_MS);

		await expect(result).resolves.toMatchObject({
			ok: false,
			failure: {
				code: 'CONTENT_SCRIPT_UNAVAILABLE',
				message: 'Content script did not respond before the messaging timeout.',
			},
		});
	});

	it('waits for a slow content script that is still alive', async () => {
		vi.useFakeTimers();
		let finish!: (value: ExtensionResult<{ batch: ObservationBatch }>) => void;
		const collectObservationBatch = vi.fn(() => new Promise<ExtensionResult<{ batch: ObservationBatch }>>((resolve) => { finish = resolve; }));
		const api = await loadBackgroundApi({ tab: HTTP_TAB, contentApi: { collectObservationBatch } });

		const result = api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' });
		await vi.advanceTimersByTimeAsync(CONTENT_SCRIPT_TIMEOUT_MS * 2);
		finish(ok({ batch: undefined as unknown as ObservationBatch }));
		await vi.advanceTimersByTimeAsync(0);

		// The slow answer is consumed (here it is malformed, so it fails later),
		// not reported as a missing content script.
		const settled = await result;
		expect(settled.ok ? undefined : settled.failure.message).not.toBe('Content script did not respond before the messaging timeout.');
	});

	it('releases fresh-analysis ownership when registry loading throws', async () => {
		vi.useFakeTimers();
		const registryFailure = new Error('registry load failed');
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			getRuntimeRegistry: vi.fn(async () => {
				throw registryFailure;
			}),
			contentApi: {
				getObservationSessionState: vi.fn(async () => ok({
					status: 'dirty' as const,
					throttleMs: 1_500,
					pendingMutationCount: 1,
					sessionId: 'session-1',
					expectedUrl: HTTP_TAB.url!,
				})),
			},
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' }),
		).rejects.toBe(registryFailure);

		harness.runtime.handleRuntimeMessage({
			type: 'kaiju-deepscope.observation-dirty.v1',
			sessionId: 'session-1',
			expectedUrl: HTTP_TAB.url!,
			observedAt: 1_700_000_000_250,
			pendingMutationCount: 1,
		}, { tab: { id: HTTP_TAB.id!, incognito: false } });
		await vi.advanceTimersByTimeAsync(250);

		expect(harness.contentApi.getObservationSessionState).toHaveBeenCalledOnce();
	});

	it('returns stored snapshot analysis without probing content runtime in snapshot-first mode', async () => {
		const collectObservationBatch = vi.fn(async () => ok({ batch: makeObservationBatch() }));
		const cachedAnalysis = { ...makeAnalysis(), source: 'cache' as const };
		const cachedReplayTrace = makeDetectionReplayTrace({ completedMode: 'event' });
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			cachedAnalysis,
			cachedReplayTrace,
			contentApi: { collectObservationBatch },
		});

		const result = await harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'while-panel-open' });

		expect(result).toMatchObject({
			ok: true,
			value: {
				analysis: {
					source: 'cache',
				},
				snapshot: {
					status: 'hit',
				},
				replayTrace: {
					completedMode: 'event',
				},
				session: undefined,
			},
		});

		expect(collectObservationBatch).not.toHaveBeenCalled();
		expect(harness.mocks.getRuntimeRegistry).not.toHaveBeenCalled();
		expect(harness.mocks.saveMatcherJobRecord).not.toHaveBeenCalled();
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
		expect(harness.contentApi.getObservationSessionState).not.toHaveBeenCalled();
		expect(harness.contentApi.beginObservationSession).not.toHaveBeenCalled();
		expect(harness.mocks.getCachedReplayTrace).toHaveBeenCalledWith(HTTP_TAB.url);
		expect(harness.mocks.setBadge).toHaveBeenCalledExactlyOnceWith(VISIBLE_TAB_TARGET.tabId, 0, undefined);
	});

	it('returns a same-origin fallback without restoring its badge on another page', async () => {
		const url = 'https://example.com/another-page';
		const analysis = { ...makeAnalysis(makeSignals({ url })), source: 'cache' as const };
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });
		harness.mocks.getBestVisibleDetectionSessionSnapshot.mockResolvedValueOnce({
			...makeDetectionSnapshotFromAnalysis(analysis),
			urlHash: createDetectionStorageHash(url),
		});

		await expect(harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }))
			.resolves.toMatchObject({ ok: true, value: { analysis, snapshot: { status: 'hit' } } });
		expect(harness.mocks.setBadge).not.toHaveBeenCalled();
		expect(harness.contentApi.collectObservationBatch).not.toHaveBeenCalled();
	});

	it('recollects an exact-URL snapshot retired by navigation instead of accepting it as current', async () => {
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });
		const snapshot = {
			...makeDetectionSnapshotFromAnalysis({ ...makeAnalysis(), source: 'cache' }),
			status: 'stale' as const,
		};
		harness.mocks.getBestVisibleDetectionSessionSnapshot.mockResolvedValueOnce(snapshot);

		await expect(harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }))
			.resolves.toMatchObject({ ok: true, value: { analysis: { source: 'fresh' }, snapshot: { status: 'miss' } } });
		expect(harness.contentApi.collectObservationBatch).toHaveBeenCalledOnce();
		expect(harness.mocks.getCachedReplayTrace).not.toHaveBeenCalled();
	});

	it('returns stored snapshot analysis without reopening observation when observation is disabled', async () => {
		const cachedAnalysis = { ...makeAnalysis(), source: 'cache' as const };
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			cachedAnalysis,
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: { source: 'cache' },
				snapshot: { status: 'hit' },
				session: undefined,
			},
		});

		expect(harness.contentApi.beginObservationSession).not.toHaveBeenCalled();
	});

	it('returns queued cache-miss output and persists normalized output later', async () => {
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: {
					source: 'fresh',
				},
				snapshot: {
					status: 'miss',
					key: 'analysis:https://example.com',
				},
				session: undefined,
			},
		});

		expect(harness.mocks.getBestVisibleDetectionSessionSnapshot).toHaveBeenCalledWith(VISIBLE_TAB_TARGET);
		expect(harness.contentApi.collectObservationBatch).toHaveBeenCalledOnce();
		expect(harness.mocks.getRuntimeRegistry).toHaveBeenCalledOnce();
		expect(harness.mocks.analyzeSite).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot)).toHaveLength(2));
		const [recording, final] = terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot);
		expect(recording).toMatchObject({ analysis: { source: 'fresh' }, matcherProgress: { phase: 'recording' } });
		expect(final).not.toHaveProperty('matcherProgress');
		expect(harness.mocks.saveReplayTrace).toHaveBeenCalledWith(expect.objectContaining({
			completedMode: 'event',
		}));
		expect(harness.contentApi.beginObservationSession).not.toHaveBeenCalled();
	});

	it('queues a refresh while returning the latest stored output when one exists', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			cachedAnalysis: { ...makeAnalysis(), source: 'cache' as const },
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: {
					source: 'cache',
				},
				snapshot: {
					status: 'hit',
				},
				enrichment: {
					status: 'pending',
				},
			},
		});

		expect(harness.mocks.getBestVisibleDetectionSessionSnapshot).toHaveBeenCalledWith(VISIBLE_TAB_TARGET);
		expect(harness.contentApi.collectObservationBatch).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot)).toHaveLength(2));
	});

	it('routes fresh analysis through the event pipeline', async () => {
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: {
					url: HTTP_TAB.url,
					hostname: 'example.com',
					source: 'fresh',
					results: [],
				},
				snapshot: {
					status: 'bypassed',
					key: 'analysis:https://example.com',
				},
				session: undefined,
			},
		});

		expect(harness.contentApi.collectObservationBatch).toHaveBeenCalledOnce();
		expect(harness.mocks.analyzeSite).not.toHaveBeenCalled();
		// Wait for the terminal revision; partition progress revisions come first.
		await vi.waitFor(() => expect(harness.mocks.saveReplayTrace).toHaveBeenCalledWith(expect.objectContaining({
			completedMode: 'event',
		})));
		expect(terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot)).toContainEqual(expect.objectContaining({
			analysis: expect.objectContaining({
				url: HTTP_TAB.url,
				hostname: 'example.com',
				source: 'fresh',
				results: [],
			}),
		}));
		expect(harness.contentApi.beginObservationSession).not.toHaveBeenCalled();
	});

	it('returns VALIDATION_ERROR when collected signals belong to a different document', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			contentApi: {
				collectObservationBatch: vi.fn(async () => ok({ batch: makeObservationBatch(makeSignals({
					url: 'https://other.example/products',
					hostname: 'other.example',
				})) })),
			},
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' }),
		).resolves.toMatchObject({
			ok: false,
			failure: {
				code: 'VALIDATION_ERROR',
			},
		});

		expect(harness.mocks.analyzeSite).not.toHaveBeenCalled();
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
	});

	it('starts an observation session after a fresh refresh analysis', async () => {
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: {
					source: 'fresh',
				},
				snapshot: {
					status: 'bypassed',
				},
				session: {
					status: 'observing',
				},
			},
		});

		expect(harness.mocks.getRuntimeRegistry).toHaveBeenCalledOnce();
	});

	it('returns replay history for the requested visible analysis URL', async () => {
		const trace = makeDetectionReplayTrace({ resultCount: 2 });
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			cachedReplayHistory: [trace],
		});

		await expect(harness.api.getReplayTraceHistory({ url: HTTP_TAB.url! })).resolves.toMatchObject({
			ok: true,
			value: [
				expect.objectContaining({ resultCount: 2 }),
			],
		});
		expect(harness.mocks.getCachedReplayTraceHistory).toHaveBeenCalledWith(HTTP_TAB.url!);
	});

	it('carries source-content requirements into the live observation session', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			collectionPlan: makeSourceEnrichmentCollectionPlan(),
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'while-panel-open' }),
		).resolves.toMatchObject({ ok: true });

		expect(harness.contentApi.beginObservationSession).toHaveBeenCalledWith(expect.objectContaining({
			includeScriptContent: true,
			includeStylesheetContent: true,
		}));
	});

	it('starts a panel-owned observation for an explicit while-panel-open request', async () => {
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				snapshot: {
					status: 'bypassed',
				},
				session: {
					status: 'observing',
				},
			},
		});

		expect(harness.contentApi.beginObservationSession).toHaveBeenCalledOnce();
	});
});
