import { describe, expect, it, vi } from 'vitest';

import type { ObservationBatch } from '@deepscope/detection/observations';

import type * as observe from '../../../lib/content/observe/index.ts';
import { ok } from '../../../lib/messaging/result.ts';
import { HTTP_TAB, OBSERVATION_TARGET, VISIBLE_TAB_TARGET, terminalSnapshots } from './fixtures.ts';
import { configureBackgroundApiTests, loadBackgroundApiHarness } from './harness.ts';

configureBackgroundApiTests();

describe('background observation session baseline', { concurrent: false }, () => {
	it('recovers dirty observation sessions with a fresh event analysis when no late batch is queued', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			contentApi: {
				getObservationSessionState: vi.fn(async () => ok({
					status: 'dirty' as const,
					throttleMs: 1_500,
					pendingMutationCount: 2,
					sessionId: 'session-1',
					expectedUrl: HTTP_TAB.url!,
				})),
			},
		});

		await expect(harness.api.refreshObservationSession(OBSERVATION_TARGET)).resolves.toMatchObject({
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

		expect(harness.contentApi.collectObservationBatch).toHaveBeenCalledOnce();
		expect(harness.contentApi.beginObservationSession).toHaveBeenCalledOnce();
	});



	it('reruns the event pipeline over combined baseline and late observations', async () => {
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' }),
		).resolves.toMatchObject({ ok: true });

		const dirtyState: observe.StateType = {
			status: 'dirty',
			throttleMs: 1_500,
			pendingMutationCount: 1,
			sessionId: 'session-1',
			expectedUrl: HTTP_TAB.url!,
		};
		const lateTarget = { url: HTTP_TAB.url!, hostname: 'example.com' };
		const lateBatch: ObservationBatch = {
			target: lateTarget,
			interface: 'extension',
			observedAt: 1_700_000_000_500,
			observations: [{
				kind: 'scriptSrc',
				interface: 'extension',
				collector: 'content-observer',
				target: lateTarget,
				observedAt: 1_700_000_000_500,
				value: 'https://example.com/late.js',
			}],
		};

		vi.mocked(harness.contentApi.getObservationSessionState).mockResolvedValueOnce(ok(dirtyState));
		vi.mocked(harness.contentApi.flushObservationBatch).mockResolvedValueOnce(ok({
			batch: lateBatch,
			stats: {
				queuedCount: 1,
				acceptedCount: 1,
				duplicateDropCount: 0,
				queueLimitDropCount: 0,
				stormLimitDropCount: 0,
				acceptedInStormWindow: 1,
			},
			session: dirtyState,
		}));

		await expect(harness.api.refreshObservationSession(OBSERVATION_TARGET)).resolves.toMatchObject({
			ok: true,
			value: {
				snapshot: { status: 'bypassed' },
			},
		});

		expect(harness.contentApi.collectObservationBatch).toHaveBeenCalledOnce();
		expect(harness.contentApi.flushObservationBatch).toHaveBeenCalledOnce();
		expect(harness.contentApi.beginObservationSession).toHaveBeenCalledOnce();
		expect(harness.mocks.getRuntimeRegistry).toHaveBeenCalledTimes(2);
		// The refresh matcher runs over the merged batch. It may supersede the initial
		// job before that job's final revision, so assert on the refresh's own output.
		await vi.waitFor(() => expect(harness.mocks.runMatcherJob).toHaveBeenCalledTimes(2));
		expect(harness.mocks.runMatcherJob.mock.calls[1]![0].batch.observations).toContainEqual(
			expect.objectContaining({ value: 'https://example.com/late.js' }),
		);
		const refreshJobId = harness.mocks.runMatcherJob.mock.calls[1]![0].job.jobId;
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'matcher-job-complete', expect.objectContaining({ jobId: refreshJobId }),
		));
		expect(terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot).at(-1)).not.toHaveProperty('matcherProgress');
		expect(harness.mocks.analyzeSite).not.toHaveBeenCalled();
	});

	it('merges queued late observations after service-worker batch recovery', async () => {
		const dirtyState: observe.StateType = {
			status: 'dirty',
			throttleMs: 1_500,
			pendingMutationCount: 1,
			sessionId: 'session-1',
			expectedUrl: HTTP_TAB.url!,
		};
		const lateTarget = { url: HTTP_TAB.url!, hostname: 'example.com' };
		const lateBatch: ObservationBatch = {
			target: lateTarget,
			interface: 'extension',
			observedAt: 1_700_000_000_500,
			observations: [{
				kind: 'scriptSrc',
				interface: 'extension',
				collector: 'content-observer',
				target: lateTarget,
				observedAt: 1_700_000_000_500,
				value: 'https://example.com/late.js',
			}],
		};
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			contentApi: {
				getObservationSessionState: vi.fn(async () => ok(dirtyState)),
				flushObservationBatch: vi.fn(async () => ok({
					batch: lateBatch,
					stats: {
						queuedCount: 1,
						acceptedCount: 1,
						duplicateDropCount: 0,
						queueLimitDropCount: 0,
						stormLimitDropCount: 0,
						acceptedInStormWindow: 1,
					},
					session: dirtyState,
				})),
			},
		});

		await expect(harness.api.refreshObservationSession(OBSERVATION_TARGET)).resolves.toMatchObject({
			ok: true,
			value: {
				snapshot: { status: 'bypassed' },
			},
		});

		expect(harness.contentApi.collectObservationBatch).toHaveBeenCalledOnce();
		expect(harness.contentApi.flushObservationBatch).toHaveBeenCalledOnce();
		expect(harness.contentApi.beginObservationSession).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot)).toHaveLength(2));
	});

	it('rejects observation refresh when the session belongs to a previous page path', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: { id: 7, windowId: 3, url: 'https://example.com/pricing' },
			contentApi: {
				getObservationSessionState: vi.fn(async () => ok({
					status: 'dirty' as const,
					throttleMs: 1_500,
					pendingMutationCount: 2,
					sessionId: 'session-1',
					expectedUrl: 'https://example.com/products',
				})),
			},
		});

		await expect(harness.api.refreshObservationSession(OBSERVATION_TARGET)).resolves.toMatchObject({
			ok: false,
			failure: {
				code: 'OBSERVATION_SESSION_UNAVAILABLE',
				message: 'The visible tab navigated away from the observed document.',
			},
		});

		expect(harness.contentApi.collectObservationBatch).not.toHaveBeenCalled();
		expect(harness.contentApi.beginObservationSession).not.toHaveBeenCalled();
	});

	it('rejects observation refresh when the targeted session is unavailable', async () => {
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB });

		await expect(harness.api.refreshObservationSession(OBSERVATION_TARGET)).resolves.toMatchObject({
			ok: false,
			failure: {
				code: 'OBSERVATION_SESSION_UNAVAILABLE',
			},
		});

		expect(harness.contentApi.collectObservationBatch).not.toHaveBeenCalled();
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
	});

	// Owner decision: activation is a priority signal, not cancellation. A live
	// observation in a background tab keeps refreshing its own document.
	it('keeps refreshing a live observation after its browser tab becomes inactive', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, active: false },
			contentApi: {
				getObservationSessionState: vi.fn(async () => ok({
					status: 'dirty' as const,
					throttleMs: 1_500,
					pendingMutationCount: 2,
					sessionId: 'session-1',
					expectedUrl: HTTP_TAB.url!,
				})),
			},
		});

		await expect(harness.api.refreshObservationSession(OBSERVATION_TARGET)).resolves.toMatchObject({ ok: true });

		expect(harness.contentApi.getObservationSessionState).toHaveBeenCalled();
		expect(harness.contentApi.flushObservationBatch).toHaveBeenCalled();
	});

	it('forwards stop requests to the targeted content script session', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			contentApi: {
				getObservationSessionState: vi.fn(async () => ok({
					status: 'observing' as const,
					throttleMs: 1_500,
					pendingMutationCount: 0,
					sessionId: 'session-1',
					expectedUrl: HTTP_TAB.url!,
				})),
			},
		});

		await expect(harness.api.stopObservationSession(OBSERVATION_TARGET)).resolves.toMatchObject({
			ok: true,
			value: {
				status: 'stopped',
			},
		});

		expect(harness.contentApi.stopObservationSession).toHaveBeenCalledOnce();
		expect(harness.contentApi.stopObservationSession).toHaveBeenCalledWith(OBSERVATION_TARGET);
	});
});
