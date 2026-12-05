import { describe, expect, it, vi } from 'vitest';

import type { DetectionReplayTrace } from '@deepscope/detection/pipeline';

import type { MatcherJobRecord, MatcherJobRunResult } from '../../../lib/matcher/index.ts';
import { ok } from '../../../lib/messaging/result.ts';
import type { MatcherJobStore } from '../../../lib/persistence/ports.ts';
import { createDetectionStorageHash, getDetectionOriginSnapshotKey, getDetectionSessionSnapshotKey, MATCHER_JOB_CACHE_PREFIX } from '../../../lib/storage/contracts.ts';
import {
	HTTP_TAB,
	VISIBLE_TAB_TARGET,
	makeDeferred,
	makeMatcherRunResult,
	makeMultiSurfaceEnrichmentCollectionPlan,
	makeObservationBatch,
	makeSignals,
	makeTextEnrichmentCollectionPlan,
	terminalSnapshots,
} from './fixtures.ts';
import { configureBackgroundApiTests, loadBackgroundApiHarness } from './harness.ts';

configureBackgroundApiTests();

describe('background matcher publication', { concurrent: false }, () => {
	it('releases matcher-owned batch and registry state when recording persistence fails', async () => {
		const updateMatcherJobRecord = vi.fn(async () => null);
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			updateMatcherJobRecord,
			saveSnapshot: async (snapshot) => {
				if (snapshot.matcherProgress?.phase === 'recording') throw new Error('recording write failed');
				return {
					accepted: true,
					sessionStorageKey: getDetectionSessionSnapshotKey(snapshot.key),
					originStorageKey: getDetectionOriginSnapshotKey(snapshot.key.originHash),
					snapshot,
				};
			},
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }),
		).resolves.toMatchObject({ ok: true, value: { snapshot: { status: 'miss' } } });
		await vi.waitFor(() => expect(updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'failed', reason: 'persistence-failed' }),
		));

		harness.mocks.sendMessage.mockClear();
		harness.runtime.onTabNavigation(HTTP_TAB.id!);
		expect(harness.mocks.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({
			type: 'matcher.cancel-job',
		}));
	});

	it('collects enrichment after registration but waits to dispatch until initial matching completes', async () => {
		const initialCompletion = makeDeferred();
		let completedUpdateCount = 0;
		const updateMatcherJobRecord = vi.fn<MatcherJobStore['updateMatcherJob']>(async (_job, patch) => {
			if (patch.status === 'completed') {
				completedUpdateCount += 1;
				if (completedUpdateCount === 1) {
					await initialCompletion.promise;
				}
			}

			return null;
		});
		const collectObservationBatch = vi.fn(async (_input: unknown) => ok({ batch: makeObservationBatch() }));
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			collectionPlan: makeTextEnrichmentCollectionPlan(),
			contentApi: { collectObservationBatch },
			updateMatcherJobRecord,
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: { source: 'fresh' },
				snapshot: { status: 'miss' },
				enrichment: { status: 'pending' },
			},
		});

		expect(collectObservationBatch).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'dispatching' }),
		));
		await vi.waitFor(() => expect(collectObservationBatch).toHaveBeenCalledTimes(2));
		expect(harness.mocks.saveMatcherJobRecord).toHaveBeenCalledOnce();
		expect(collectObservationBatch.mock.calls[1]?.[0]).toMatchObject({
			includeText: true,
			tier: 'enrichment',
		});
		initialCompletion.resolve(undefined);
		await vi.waitFor(() => expect(harness.mocks.saveMatcherJobRecord).toHaveBeenCalledTimes(2));
		expect(updateMatcherJobRecord).not.toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'canceled', reason: 'newer-job' }),
		);
	});

	it('merges multiple enrichment evidence passes into one follow-up matcher run', async () => {
		const collectObservationBatch = vi.fn(async (_input: unknown) => ok({ batch: makeObservationBatch() }));
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			collectionPlan: makeMultiSurfaceEnrichmentCollectionPlan(),
			contentApi: { collectObservationBatch },
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: { source: 'fresh' },
				snapshot: { status: 'miss' },
			},
		});

		await vi.waitFor(() => expect(collectObservationBatch).toHaveBeenCalledTimes(3));
		await vi.waitFor(() => expect(harness.mocks.saveMatcherJobRecord).toHaveBeenCalledTimes(2));
		await vi.waitFor(() => expect(terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot)).toHaveLength(4));
		expect(harness.mocks.saveReplayTrace).toHaveBeenCalledOnce();
		const savedSnapshots = terminalSnapshots(harness.mocks.saveDetectionSessionSnapshot);
		expect(savedSnapshots.map((snapshot) => snapshot.enrichment.status)).toEqual([
			'pending', 'pending', 'complete', 'complete',
		]);
		expect(savedSnapshots[0]?.matcherProgress?.phase).toBe('recording');
		expect(savedSnapshots[1]?.replaySummary).toBeUndefined();
		expect(savedSnapshots[2]?.matcherProgress?.phase).toBe('recording');
		expect(savedSnapshots[3]?.replaySummary).toMatchObject({ resultCount: expect.any(Number) });
		expect(collectObservationBatch.mock.calls.map(([input]) => (input as { tier?: string }).tier)).toEqual([
			'initial',
			'enrichment',
			'enrichment',
		]);
	});

	// An evidence pass that reached a live script and ran out of time was
	// reported as CONTENT_SCRIPT_UNAVAILABLE, as if the script were missing.
	it('reports a timed-out evidence pass as busy, not unavailable', async () => {
		const collectObservationBatch = vi.fn((input: unknown) => (input as { tier?: string }).tier === 'enrichment'
			? new Promise<never>(() => undefined)
			: Promise.resolve(ok({ batch: makeObservationBatch() })));
		vi.useFakeTimers();
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			collectionPlan: makeTextEnrichmentCollectionPlan(),
			contentApi: { collectObservationBatch },
		});
		const analysis = harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' });
		for (let step = 0; step < 50 && collectObservationBatch.mock.calls.length < 2; step++) await vi.advanceTimersByTimeAsync(10);
		await expect(analysis).resolves.toMatchObject({ ok: true });
		expect(collectObservationBatch).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(10_000);
		expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'evidence-pass-collection-skipped',
			expect.objectContaining({ code: 'CONTENT_SCRIPT_BUSY' }),
		);
	});

	it('cancels active visible-session matcher work when a newer analysis supersedes it', async () => {
		const firstDispatchRegistered = makeDeferred();
		let dispatchingUpdateCount = 0;
		const updateMatcherJobRecord = vi.fn<MatcherJobStore['updateMatcherJob']>(async (_job, patch) => {
			if (patch.status === 'dispatching') {
				dispatchingUpdateCount += 1;
				if (dispatchingUpdateCount === 1) {
					await firstDispatchRegistered.promise;
				}
			}

			return null;
		});
		const collectObservationBatch = vi.fn(async (_input: unknown) => ok({ batch: makeObservationBatch() }));
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			contentApi: { collectObservationBatch },
			updateMatcherJobRecord,
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: { snapshot: { status: 'miss' } },
		});
		await vi.waitFor(() => expect(updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'dispatching' }),
		));

		await expect(
			harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' }),
		).resolves.toMatchObject({
			ok: true,
			value: { snapshot: { status: 'bypassed' } },
		});

		await vi.waitFor(() => expect(updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'canceled', reason: 'newer-job' }),
		));
		const canceledJobId = updateMatcherJobRecord.mock.calls.find(([, patch]) =>
			patch.status === 'canceled' &&
			patch.reason === 'newer-job'
		)?.[0].jobId;

		firstDispatchRegistered.resolve(undefined);
		await vi.waitFor(() => expect(updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'completed' }),
		));
		const completedJobIds = updateMatcherJobRecord.mock.calls
			.filter(([, patch]) => patch.status === 'completed')
			.map(([job]) => job.jobId);
		expect(completedJobIds).not.toContain(canceledJobId);
	});

	it('supersedes matcher work from an older observation session on the same tab', async () => {
		const firstDispatchRegistered = makeDeferred();
		let dispatchingUpdateCount = 0;
		let observationSession = 0;
		const updateMatcherJobRecord = vi.fn<MatcherJobStore['updateMatcherJob']>(async (_job, patch) => {
			if (patch.status === 'dispatching') {
				dispatchingUpdateCount += 1;
				if (dispatchingUpdateCount === 1) await firstDispatchRegistered.promise;
			}
			return null;
		});
		const beginObservationSession = vi.fn(async () => {
			observationSession += 1;
			return ok({
				status: 'observing' as const,
				sessionId: `session-${observationSession}`,
				expectedUrl: HTTP_TAB.url!,
				startedAt: 1_700_000_000_000 + observationSession,
				expiresAt: Number.MAX_SAFE_INTEGER,
				throttleMs: 1_500,
				pendingMutationCount: 0,
			});
		});
		const harness = await loadBackgroundApiHarness({
			tab: HTTP_TAB,
			contentApi: { beginObservationSession },
			updateMatcherJobRecord,
		});
		const request = { target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'while-panel-open' } as const;

		await expect(harness.api.analyzeVisibleTab(request)).resolves.toMatchObject({ ok: true });
		await vi.waitFor(() => expect(updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'dispatching' }),
		));

		await expect(harness.api.analyzeVisibleTab(request)).resolves.toMatchObject({ ok: true });
		await vi.waitFor(() => expect(updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'canceled', reason: 'newer-job' }),
		));

		firstDispatchRegistered.resolve(undefined);
	});

	it('skips persistent analysis and replay writes for incognito visible tabs', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, incognito: true },
		});

		await expect(
			harness.api.analyzeVisibleTab({ target: { ...VISIBLE_TAB_TARGET, incognito: true }, mode: 'snapshot-first', observe: 'while-panel-open' }),
		).resolves.toMatchObject({
			ok: true,
			value: {
				analysis: {
					source: 'fresh',
				},
				snapshot: {
					status: 'miss',
				},
				sessionTarget: {
					tabId: HTTP_TAB.id,
					sessionId: 'session-1',
					incognito: true,
				},
				replayHistory: [],
			},
		});

		expect(harness.mocks.getBestVisibleDetectionSessionSnapshot).not.toHaveBeenCalled();
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
		expect(harness.mocks.saveReplayTrace).not.toHaveBeenCalled();
		expect(harness.contentApi.beginObservationSession).toHaveBeenCalledOnce();
	});

	it.each([false, true])('enforces matcher storage policy through a completed background scan (private: %s)', async (incognito) => {
		const scanUrl = 'https://example.com/matcher-retention-sentinel?visit=test';
		const target = { ...VISIBLE_TAB_TARGET, url: scanUrl, urlHash: createDetectionStorageHash(scanUrl), incognito };
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, url: scanUrl, incognito },
			matcherPersistence: 'browser',
			contentApi: {
				collectObservationBatch: vi.fn(async () => ok({
					batch: makeObservationBatch(makeSignals({ url: scanUrl })),
				})),
			},
		});

		if (incognito) {
			harness.storage.local.get.mockRejectedValueOnce(new Error('Storage unavailable'));
			harness.storage.local.remove.mockRejectedValueOnce(new Error('Storage unavailable'));
		}

		await expect(harness.api.analyzeVisibleTab({ target, mode: 'refresh', observe: 'none' }))
			.resolves.toMatchObject({ ok: true });
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'matcher-job-complete', expect.objectContaining({ tabId: 7 }),
		));

		expect(harness.mocks.runMatcherJob).toHaveBeenCalledOnce();
		const writes = harness.storage.local.set.mock.calls.flatMap(([values]) => Object.entries(values));
		const records = [...harness.storage.values].filter(([key]) => key.startsWith(MATCHER_JOB_CACHE_PREFIX));
		if (incognito) {
			expect(harness.storage.local.get).not.toHaveBeenCalled();
			expect(harness.storage.local.remove).not.toHaveBeenCalled();
			expect(writes).toEqual([]);
			expect(records).toEqual([]);
			expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
			expect(harness.mocks.saveReplayTrace).not.toHaveBeenCalled();
		} else {
			expect(writes.map(([, value]) => (value as MatcherJobRecord).status))
				.toEqual(['queued', 'dispatching', 'streaming', 'recording', 'completed']);
			expect(records).toEqual([[expect.stringMatching(/^matcher-job:/), expect.objectContaining({
				status: 'completed', reason: 'completed',
			})]]);
			// Ordinary records keep only the lifecycle projection, never the document URL.
			expect(JSON.stringify(records)).not.toContain(scanUrl);
		}
	});

	it.each([false, true])('records matcher failure diagnostics according to tab privacy: %s', async (incognito) => {
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, incognito }, matcherPersistence: 'browser',
		});
		const message = 'Matcher failed on https://failure.example/private/path?document=fixture';
		harness.mocks.runMatcherJob.mockRejectedValueOnce(new Error(message));

		await expect(harness.api.analyzeVisibleTab({
			target: { ...VISIBLE_TAB_TARGET, incognito }, mode: 'refresh', observe: 'none',
		})).resolves.toMatchObject({ ok: true });
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'analysis-queued-persist-threw', expect.objectContaining(incognito ? { errorType: 'Error' } : { message }),
		));
		const details = harness.mocks.logEvent.mock.calls.find(([event]) => event === 'analysis-queued-persist-threw')?.[1];
		expect(harness.mocks.updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String) }),
			expect.objectContaining({ status: 'failed', reason: 'worker-failed' }));
		if (incognito) {
			expect(details).not.toHaveProperty('message');
			expect(details).not.toHaveProperty('hostname');
			expect(harness.storage.local.get).not.toHaveBeenCalled();
			expect(harness.storage.local.remove).not.toHaveBeenCalled();
			expect(harness.storage.local.set).not.toHaveBeenCalled();
			expect([...harness.storage.values]).toEqual([]);
		} else {
			expect([...harness.storage.values.values()]).toEqual([
				expect.objectContaining({ status: 'failed', errorMessage: message }),
			]);
		}
	});

	it('returns the completed private panel result without writing replay, snapshots, or matcher records', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, incognito: true }, matcherPersistence: 'browser',
		});
		const result = await harness.api.analyzeVisibleTab({
			target: { ...VISIBLE_TAB_TARGET, incognito: true }, mode: 'refresh', observe: 'while-panel-open',
		});
		expect(result).toMatchObject({
			ok: true,
			value: { analysis: { url: HTTP_TAB.url }, replayTrace: { completedMode: 'event' } },
		});
		if (result.ok) expect(result.value.enrichment?.status).not.toBe('pending');
		expect(harness.mocks.runMatcherJob).toHaveBeenCalled();
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
		expect(harness.mocks.saveReplayTrace).not.toHaveBeenCalled();
		expect(harness.storage.local.set).not.toHaveBeenCalled();
		expect([...harness.storage.values]).toEqual([]);
	});

	it('bounds the private panel result when an owned matcher never replies', async () => {
		const matching = makeDeferred<MatcherJobRunResult>();
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, incognito: true }, matcherPersistence: 'browser',
		});
		vi.useFakeTimers();
		harness.mocks.runMatcherJob.mockImplementationOnce(() => matching.promise);
		const response = harness.api.analyzeVisibleTab({
			target: { ...VISIBLE_TAB_TARGET, incognito: true }, mode: 'refresh', observe: 'while-panel-open',
		});
		try {
			await vi.waitFor(() => expect(harness.mocks.runMatcherJob).toHaveBeenCalledOnce());
			await vi.advanceTimersByTimeAsync(10_000);
			await expect(response).resolves.toMatchObject({ ok: false, failure: { code: 'ANALYSIS_TIMEOUT' } });
			expect(harness.storage.local.set).not.toHaveBeenCalled();
		} finally {
			harness.runtime.onTabNavigation(7);
			const request = harness.mocks.runMatcherJob.mock.calls[0]?.[0];
			if (request) matching.resolve(makeMatcherRunResult(request));
		}
	});

	it('delivers only the newer private result when Refresh replaces work for the same URL', async () => {
		const olderMatcher = makeDeferred<MatcherJobRunResult>();
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, incognito: true }, matcherPersistence: 'browser',
		});
		harness.mocks.runMatcherJob.mockImplementationOnce(() => olderMatcher.promise);
		const refresh = () => harness.api.analyzeVisibleTab({
			target: { ...VISIBLE_TAB_TARGET, incognito: true }, mode: 'refresh', observe: 'while-panel-open',
		});

		const older = refresh();
		await vi.waitFor(() => expect(harness.mocks.runMatcherJob).toHaveBeenCalledOnce());
		const current = refresh();
		await expect(older).resolves.toMatchObject({ ok: false, failure: { code: 'VALIDATION_ERROR' } });
		await expect(current).resolves.toMatchObject({
			ok: true,
			value: { analysis: { url: HTTP_TAB.url }, replayTrace: { completedMode: 'event' } },
		});
		const badgeCount = harness.mocks.setBadge.mock.calls.length;
		olderMatcher.resolve(makeMatcherRunResult(harness.mocks.runMatcherJob.mock.calls[0]![0]));
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'analysis-queued-persist-failed', expect.objectContaining({ code: 'VALIDATION_ERROR' }),
		));
		expect(harness.mocks.setBadge).toHaveBeenCalledTimes(badgeCount);
		expect(harness.storage.local.set).not.toHaveBeenCalled();
	});

	it('withholds the private panel result when its document is revoked before the matcher completes', async () => {
		const matching = makeDeferred<MatcherJobRunResult>();
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, incognito: true }, matcherPersistence: 'browser',
		});
		harness.mocks.runMatcherJob.mockImplementationOnce(() => matching.promise);
		const response = harness.api.analyzeVisibleTab({
			target: { ...VISIBLE_TAB_TARGET, incognito: true }, mode: 'refresh', observe: 'while-panel-open',
		});
		await vi.waitFor(() => expect(harness.mocks.runMatcherJob).toHaveBeenCalledOnce());
		harness.runtime.onTabNavigation(7);
		await expect(response).resolves.toMatchObject({ ok: false, failure: { code: 'VALIDATION_ERROR' } });
		matching.resolve(makeMatcherRunResult(harness.mocks.runMatcherJob.mock.calls[0]![0]));
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'analysis-queued-persist-failed', expect.objectContaining({ code: 'VALIDATION_ERROR' }),
		));
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
		expect(harness.storage.local.set).not.toHaveBeenCalled();
	});

	it('does not persist a private job canceled during navigation or its late completion', async () => {
		const matching = makeDeferred<MatcherJobRunResult>();
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, incognito: true }, matcherPersistence: 'browser',
		});
		harness.mocks.runMatcherJob.mockImplementationOnce(() => matching.promise);

		await expect(harness.api.analyzeVisibleTab({
			target: { ...VISIBLE_TAB_TARGET, incognito: true }, mode: 'refresh', observe: 'none',
		})).resolves.toMatchObject({ ok: true });
		await vi.waitFor(() => expect(harness.mocks.runMatcherJob).toHaveBeenCalledOnce());
		harness.runtime.onTabNavigation(7);
		matching.resolve(makeMatcherRunResult(harness.mocks.runMatcherJob.mock.calls[0]![0]));
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'analysis-queued-persist-failed', expect.objectContaining({ code: 'VALIDATION_ERROR' }),
		));

		expect(harness.mocks.cancelMatcherJob).toHaveBeenCalled();
		expect(harness.mocks.updateMatcherJobRecord).toHaveBeenCalledWith(
			expect.objectContaining({ jobId: expect.any(String), incognito: true }),
			expect.objectContaining({ status: 'canceled', reason: 'navigation' }));
		expect(harness.mocks.logEvent).not.toHaveBeenCalledWith('matcher-job-complete', expect.anything());
		expect(harness.storage.local.get).not.toHaveBeenCalled();
		expect(harness.storage.local.remove).not.toHaveBeenCalled();
		expect(harness.storage.local.set).not.toHaveBeenCalled();
		expect([...harness.storage.values]).toEqual([]);
	});

	it.each(['navigation', 'newer-job'] as const)(
		'releases matcher ownership when detached %s cancellation fails', async (reason) => {
			const matching = makeDeferred<MatcherJobRunResult>();
			const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, incognito: true }, matcherPersistence: 'browser' });
			harness.mocks.runMatcherJob.mockImplementationOnce(() => matching.promise);
			const target = { ...VISIBLE_TAB_TARGET, incognito: true };
			await expect(harness.api.analyzeVisibleTab({ target, mode: 'refresh', observe: 'none' }))
				.resolves.toMatchObject({ ok: true });
			await vi.waitFor(() => expect(harness.mocks.runMatcherJob).toHaveBeenCalledOnce());
			const request = harness.mocks.runMatcherJob.mock.calls[0]![0];
			harness.mocks.cancelMatcherJob.mockRejectedValueOnce(new Error('Cancel failed for https://private.invalid/cancel-sentinel'));

			try {
				if (reason === 'navigation') harness.runtime.onTabNavigation(7);
				else await harness.api.analyzeVisibleTab({ target, mode: 'refresh', observe: 'none' });

				await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith('matcher-job-cancel-failed', {
					jobId: request.job.jobId, tabId: 7, reason, errorType: 'Error',
				}));
			} finally {
				matching.resolve(makeMatcherRunResult(request));
			}
			await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
				'analysis-queued-persist-failed', expect.objectContaining({ code: 'VALIDATION_ERROR' }),
			));
			expect(harness.mocks.logEvent).not.toHaveBeenCalledWith('matcher-job-complete', expect.objectContaining({ jobId: request.job.jobId }));
			expect(JSON.stringify(harness.mocks.logEvent.mock.calls)).not.toContain('cancel-sentinel');
			expect(harness.storage.local.set).not.toHaveBeenCalled();
		});

	it('keeps a canceled owner revoked when its ordinary storage update rejects', async () => {
		const matching = makeDeferred<MatcherJobRunResult>();
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB, matcherPersistence: 'browser' });
		harness.mocks.runMatcherJob.mockImplementationOnce(() => matching.promise);
		await harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' });
		await vi.waitFor(() => expect(harness.mocks.runMatcherJob).toHaveBeenCalledOnce());
		const request = harness.mocks.runMatcherJob.mock.calls[0]![0];
		harness.storage.local.get.mockRejectedValueOnce(new Error('Storage update unavailable'));

		try {
			harness.runtime.onTabNavigation(7);
			await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith('matcher-job-cancel-failed', {
				jobId: request.job.jobId, tabId: 7, reason: 'navigation', errorType: 'Error',
			}));
		} finally {
			matching.resolve(makeMatcherRunResult(request));
		}
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith(
			'analysis-queued-persist-failed', expect.objectContaining({ code: 'VALIDATION_ERROR' }),
		));
		expect(harness.mocks.logEvent).not.toHaveBeenCalledWith('matcher-job-complete', expect.objectContaining({ jobId: request.job.jobId }));
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
		expect(harness.storage.values.get(`${MATCHER_JOB_CACHE_PREFIX}${request.job.jobId}`)).toMatchObject({ status: 'canceled' });
	});

	it.each(['tab validation', 'recording status', 'recording revision', 'replay save', 'replay history', 'final revision', 'current job'] as const)(
		'checks publication rights after awaiting %s',
		async (stage) => {
			const matching = makeDeferred<MatcherJobRunResult>();
			const waiting = makeDeferred();
			const release = makeDeferred();
			const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB, matcherPersistence: 'browser' });
			const { mocks } = harness;
			mocks.runMatcherJob.mockImplementationOnce(() => matching.promise);
			await harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' });
			await vi.waitFor(() => expect(mocks.runMatcherJob).toHaveBeenCalledOnce());
			const request = mocks.runMatcherJob.mock.calls[0]![0];
			const jobKey = `${MATCHER_JOB_CACHE_PREFIX}${request.job.jobId}`;
			const pause = async <T>(value: T): Promise<T> => {
				waiting.resolve();
				await release.promise;
				return value;
			};

			if (stage === 'tab validation' || stage === 'current job') {
				mocks.getTab.mockImplementationOnce(() => pause({ ...HTTP_TAB, active: true }));
			} else if (stage === 'recording status') {
				// The first read belongs to the streamed partition's `streaming` update.
				harness.storage.local.get
					.mockImplementationOnce(async () => ({ [jobKey]: harness.storage.values.get(jobKey) }))
					.mockImplementationOnce(() => pause({ [jobKey]: harness.storage.values.get(jobKey) }));
			} else if (stage === 'recording revision') {
				// The first read belongs to the streamed partition's progress revision.
				mocks.getLatestDetectionSessionSnapshot.mockResolvedValueOnce(null)
					.mockImplementationOnce(() => pause(null));
			} else if (stage === 'replay save') {
				mocks.saveReplayTrace.mockImplementationOnce(pause);
			} else if (stage === 'replay history') {
				mocks.getCachedReplayTraceHistory.mockImplementationOnce(() => pause([]));
			} else {
				mocks.getLatestDetectionSessionSnapshot.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
					.mockImplementationOnce(() => pause(null));
			}

			matching.resolve(makeMatcherRunResult(request));
			// Marks the moment the page navigated away, to order badge writes against it.
			const navigated = vi.fn();
			try {
				await waiting.promise;
				if (stage !== 'current job') {
					navigated();
					harness.runtime.onTabNavigation(7);
				}
			} finally {
				release.resolve();
			}
			await vi.waitFor(() => expect(mocks.logEvent.mock.calls).toEqual(expect.arrayContaining([
				[expect.stringMatching(/^analysis-queued-persist-(failed|complete)$/), expect.any(Object)],
			])));

			const completed = stage === 'current job';
			const replayStarted = completed || stage === 'replay save' || stage === 'replay history' || stage === 'final revision';
			expect(mocks.saveReplayTrace).toHaveBeenCalledTimes(replayStarted ? 1 : 0);
			expect(mocks.getCachedReplayTraceHistory).toHaveBeenCalledTimes(replayStarted && stage !== 'replay save' ? 1 : 0);
			// The badge follows each published revision, but never one written after
			// the page lost publication rights.
			const navigatedAt = navigated.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY;
			expect(mocks.setBadge.mock.invocationCallOrder.every((order) => order < navigatedAt)).toBe(true);
			if (completed) expect(mocks.setBadge).toHaveBeenCalled();
			// One streamed partition revision precedes every stage, then recording and final revisions.
			expect(mocks.saveDetectionSessionSnapshot).toHaveBeenCalledTimes(1 + (completed ? 2 : replayStarted ? 1 : 0));
			const event = mocks.logEvent.mock.calls.find(([name, details]) =>
				name === 'matcher-job-complete' && details.jobId === request.job.jobId
			);
			expect(Boolean(event)).toBe(completed);
		},
	);

	it.each(['queue storage', 'queue revision', 'partition storage', 'partition revision', 'current queue', 'current partition'] as const)(
		'checks progress publication rights after awaiting %s',
		async (stage) => {
			const matching = makeDeferred<MatcherJobRunResult>();
			const waiting = makeDeferred();
			const release = makeDeferred();
			const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB, matcherPersistence: 'browser' });
			const { mocks } = harness;
			mocks.runMatcherJob.mockImplementationOnce(() => matching.promise);
			await harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' });
			await vi.waitFor(() => expect(mocks.runMatcherJob).toHaveBeenCalledOnce());
			const request = mocks.runMatcherJob.mock.calls[0]![0];
			const result = makeMatcherRunResult(request);
			const jobKey = `${MATCHER_JOB_CACHE_PREFIX}${request.job.jobId}`;
			const pause = async <T>(value: T): Promise<T> => {
				waiting.resolve();
				await release.promise;
				return value;
			};
			const isPartition = stage.includes('partition');
			const staysCurrent = stage.startsWith('current');
			if (stage.endsWith('storage')) {
				harness.storage.local.get.mockImplementationOnce(() => pause({ [jobKey]: harness.storage.values.get(jobKey) }));
			} else {
				mocks.getLatestDetectionSessionSnapshot.mockImplementationOnce(() => pause(null));
			}

			const observer = mocks.runMatcherJob.mock.calls[0]![1]!;
			void (isPartition
				? observer.onPartition!({ partition: result.partitions[0]!, partitionCount: 1, completedPartitionCount: 1 })
				: observer.onState!({ jobId: request.job.jobId, phase: 'running', executor: 'offscreen-worker-pool', queueDepth: 1, queuedAt: 1, startedAt: 2, partitionCount: 1 }));
			try {
				await waiting.promise;
				if (!staysCurrent) harness.runtime.onTabNavigation(7);
				release.resolve();
				if (staysCurrent) {
					await vi.waitFor(() => expect(mocks.saveDetectionSessionSnapshot).toHaveBeenCalledWith(expect.objectContaining({
						matcherProgress: expect.objectContaining({ jobId: request.job.jobId, phase: 'matching' }),
					})));
				}
			} finally {
				release.resolve();
				matching.resolve(result);
			}
			await vi.waitFor(() => expect(mocks.logEvent.mock.calls).toEqual(expect.arrayContaining([
				[expect.stringMatching(/^analysis-queued-persist-(failed|complete)$/), expect.any(Object)],
			])));
			// Current owners publish this progress, the streamed final partition, recording and final revisions.
			expect(mocks.saveDetectionSessionSnapshot).toHaveBeenCalledTimes(staysCurrent ? 4 : 0);
		},
	);

	it('checks publication rights after a replacement matcher takes ownership', async () => {
		const firstMatch = makeDeferred<MatcherJobRunResult>();
		const secondMatch = makeDeferred<MatcherJobRunResult>();
		const readingHistory = makeDeferred();
		const history = makeDeferred<DetectionReplayTrace[]>();
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB, matcherPersistence: 'browser' });
		const { mocks } = harness;
		const refresh = { target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none' } as const;
		mocks.runMatcherJob.mockImplementationOnce(() => firstMatch.promise).mockImplementationOnce(() => secondMatch.promise);
		mocks.getCachedReplayTraceHistory.mockImplementationOnce(() => {
			readingHistory.resolve();
			return history.promise;
		});

		await harness.api.analyzeVisibleTab(refresh);
		await vi.waitFor(() => expect(mocks.runMatcherJob).toHaveBeenCalledOnce());
		const first = mocks.runMatcherJob.mock.calls[0]![0];
		firstMatch.resolve(makeMatcherRunResult(first));
		await readingHistory.promise;
		// Marks the moment the replacement analysis took ownership of the document.
		const superseded = vi.fn();
		superseded();
		await harness.api.analyzeVisibleTab(refresh);
		await vi.waitFor(() => expect(mocks.runMatcherJob).toHaveBeenCalledTimes(2));
		const second = mocks.runMatcherJob.mock.calls[1]![0];

		try {
			history.resolve([]);
			await vi.waitFor(() => expect(mocks.logEvent.mock.calls).toEqual(expect.arrayContaining([
				[expect.stringMatching(/^analysis-queued-persist-(failed|complete)$/), expect.any(Object)],
			])));
			// Revisions the first job published while it owned the document may set the
			// badge; nothing from it may set the badge after the replacement took over.
			const supersededAt = superseded.mock.invocationCallOrder[0]!;
			expect(mocks.setBadge.mock.invocationCallOrder.every((order) => order < supersededAt)).toBe(true);
			// The first job's partition and recording revisions; never its final one.
			expect(mocks.saveDetectionSessionSnapshot).toHaveBeenCalledTimes(2);
			expect(mocks.logEvent).not.toHaveBeenCalledWith('matcher-job-complete', expect.objectContaining({ jobId: first.job.jobId }));
		} finally {
			secondMatch.resolve(makeMatcherRunResult(second));
			await vi.waitFor(() => expect(mocks.logEvent).toHaveBeenCalledWith(
				'matcher-job-complete', expect.objectContaining({ jobId: second.job.jobId }),
			));
		}
		// The replacement's revisions are the last ones shown on the badge.
		expect(mocks.setBadge.mock.invocationCallOrder.at(-1)).toBeGreaterThan(superseded.mock.invocationCallOrder[0]!);
		expect(mocks.saveDetectionSessionSnapshot).toHaveBeenCalledTimes(5);
	});
});
