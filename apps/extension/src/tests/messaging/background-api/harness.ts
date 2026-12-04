import { afterEach, vi } from 'vitest';

import type { RuntimeTechnologyRegistryArtifact } from '@deepscope/detection/artifacts/runtime';
import type { CollectionPlan } from '@deepscope/detection/collection/plan';
import type { DetectionReplayTrace } from '@deepscope/detection/pipeline';
import type { PageSignals, SiteAnalysis } from '@deepscope/detection/types';

import type * as observe from '../../../lib/content/observe/index.ts';
import type { MatcherJobExecutorResult, MatcherJobLifecycleRecord, MatcherJobObserver, MatcherJobRecord, RunMatcherJobRequest } from '../../../lib/matcher/index.ts';
import type { ContentApi } from '../../../lib/messaging/index.ts';
import { ok } from '../../../lib/messaging/result.ts';
import type { MatcherJobStore } from '../../../lib/persistence/ports.ts';
import { getDetectionOriginSnapshotKey, getDetectionSessionSnapshotKey } from '../../../lib/storage/contracts.ts';
import type { DetectionSessionSnapshot } from '../../../lib/storage/session.ts';
import { createMockBrowserStorageArea } from '../../support/mock-browser.ts';
import { HTTP_TAB, makeAnalysis, makeDetectionSnapshotFromAnalysis, makeMatcherRunResult, makeObservationBatch, type TestTab } from './fixtures.ts';

type BackgroundApiHarnessOptions = {
	tab?: TestTab | null;
	/** What `permissions.contains` answers for DeepScope's website access. */
	siteAccess?: boolean;
	contentApi?: Partial<ContentApi>;
	cachedAnalysis?: SiteAnalysis | null;
	cachedReplayTrace?: DetectionReplayTrace | null;
	cachedReplayHistory?: DetectionReplayTrace[];
	collectionPlan?: CollectionPlan;
	/** Exercise matcher persistence through the production browser adapter. */
	matcherPersistence?: 'browser';
	getRuntimeRegistry?: () => Promise<RuntimeTechnologyRegistryArtifact>;
	updateMatcherJobRecord?: MatcherJobStore['updateMatcherJob'];
	saveSnapshot?: (snapshot: DetectionSessionSnapshot) => Promise<{
		readonly accepted: boolean;
		readonly sessionStorageKey: string;
		readonly originStorageKey: string;
		readonly snapshot: DetectionSessionSnapshot;
	}>;
};

export async function loadBackgroundApi(input: BackgroundApiHarnessOptions) {
	return (await loadBackgroundApiHarness(input)).api;
}

export async function loadBackgroundApiHarness(input: BackgroundApiHarnessOptions) {
	vi.resetModules();
	const pollingState: observe.StateType = {
		status: 'idle',
		throttleMs: 1_500,
		pendingMutationCount: 0,
	};
	const observingState: observe.StateType = {
		...pollingState,
		sessionId: 'session-1',
		expectedUrl: HTTP_TAB.url!,
		status: 'observing',
		startedAt: 1_700_000_000_000,
		expiresAt: Number.MAX_SAFE_INTEGER,
	};
	const stoppedState: observe.StateType = {
		...pollingState,
		status: 'stopped',
	};

	const contentApi = {
		collectObservationBatch: vi.fn(async () => ok({ batch: makeObservationBatch() })),
		flushObservationBatch: vi.fn(async () => ok({
			stats: {
				queuedCount: 0,
				acceptedCount: 0,
				duplicateDropCount: 0,
				queueLimitDropCount: 0,
				stormLimitDropCount: 0,
				acceptedInStormWindow: 0,
			},
			session: observingState,
		})),
		beginObservationSession: vi.fn(async () => ok(observingState)),
		stopObservationSession: vi.fn(async () => ok(stoppedState)),
		getObservationSessionState: vi.fn(async () => ok(pollingState)),
		...input.contentApi,
	} satisfies ContentApi;

	const executeScript = vi.fn(async () => [{ frameId: 0, result: undefined }]);
	const getTab = vi.fn(async (tabId: number) => {
		if (input.tab === null) throw new Error('Tab is unavailable.');
		const tab = input.tab ?? HTTP_TAB;
		if (tab.id !== tabId) throw new Error(`Tab ${tabId} is unavailable.`);
		return { ...tab, active: tab.active ?? true };
	});
	const sendMessage = vi.fn(async () => ({ ok: false, message: 'offscreen unavailable in test' }));
	const storage = createMockBrowserStorageArea();
	vi.doMock('wxt/browser', () => ({
		browser: {
			storage: { local: storage.local },
			runtime: {
				sendMessage,
				getURL: vi.fn((path: string) => `chrome-extension://kaiju-deepscope${path}`),
			},
			offscreen: undefined,
			scripting: {
				executeScript,
			},
			tabs: {
				get: getTab,
			},
			permissions: { contains: vi.fn(async () => input.siteAccess ?? true) },
		},
	}));

	const analyzeSite = vi.fn((signals: PageSignals) => makeAnalysis(signals));
	vi.doMock('@deepscope/detection/engine', () => ({
		analyzeSite,
	}));

	const { buildCollectionPlan: buildPlan } = await import('@deepscope/detection/collection/plan');
	const { createCompiledDetectionGraph } = await import('@deepscope/detection/registry/graph');
	const runtimeRegistryArtifact: RuntimeTechnologyRegistryArtifact = {
		technologies: [],
		patternTables: {},
		relationshipGraph: createCompiledDetectionGraph([], []),
		collectionPlan: input.collectionPlan ?? buildPlan([]),
		diagnosticCount: 0,
	};
	const getRuntimeRegistry = vi.fn(input.getRuntimeRegistry ?? (async () => runtimeRegistryArtifact));

	const getCachedReplayTrace = vi.fn(async () => input.cachedReplayTrace ?? null);
	const getCachedReplayTraceHistory = vi.fn(async () =>
		input.cachedReplayHistory ?? (input.cachedReplayTrace ? [input.cachedReplayTrace] : []),
	);
	const getStatus = vi.fn(async () => ({ totalAnalyses: 0, trackedOrigins: 0 }));
	const saveReplayTrace = vi.fn(async (trace: DetectionReplayTrace) => trace);
	const matcherStore = input.matcherPersistence === 'browser'
		? (await import('../../../lib/persistence/browser.ts')).browserMatcherJobStore
		: undefined;
	const saveMatcherJobRecord = vi.fn(matcherStore?.saveMatcherJob ?? (async (record: MatcherJobRecord): Promise<MatcherJobLifecycleRecord> => ({
		schemaVersion: 2,
		jobId: record.jobId,
		tabId: record.tabId,
		windowId: record.windowId,
		...(record.sessionId ? { sessionId: record.sessionId } : {}),
		contextId: record.contextId,
		status: record.status,
		mode: record.mode,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		observationCount: record.observationCount,
		partitionCount: record.partitionCount,
		completedPartitionCount: record.completedPartitionCount,
	})));
	const updateMatcherJobRecord = vi.fn(matcherStore?.updateMatcherJob ?? input.updateMatcherJobRecord ?? (async () => null));
	const getBestVisibleDetectionSessionSnapshot = vi.fn(async () => input.cachedAnalysis
		? makeDetectionSnapshotFromAnalysis(input.cachedAnalysis)
		: null);
	const getLatestDetectionSessionSnapshot = vi.fn(async () => null);
	const saveDetectionSessionSnapshot = vi.fn(input.saveSnapshot ?? (async (snapshot: DetectionSessionSnapshot) => ({
		accepted: true,
		sessionStorageKey: getDetectionSessionSnapshotKey(snapshot.key),
		originStorageKey: getDetectionOriginSnapshotKey(snapshot.key.originHash),
		snapshot,
	})));

	const timingDebug = vi.fn();
	vi.doMock('../../../lib/diagnostics/logging.ts', () => ({ get: () => ({ debug: timingDebug }) }));
	const { collectExtensionObservationBatch } = await import('../../../lib/collectors/extension-page-collector.ts');
	const cancelMatcherJob = vi.fn(async () => undefined);
	const cancelMatcherTab = vi.fn(async () => undefined);
	const touchMatcherLifecycle = vi.fn(async () => undefined);
	const releaseMatcherLifecycle = vi.fn(async () => undefined);
	const runMatcherJob = vi.fn(async (request: RunMatcherJobRequest, _observer?: MatcherJobObserver) => makeMatcherRunResult(request));
	/**
	 * Behave like the background scheduler: stream every partition to the observer
	 * before resolving with the small executor summary. Tests still control the
	 * matcher outcome through `runMatcherJob`.
	 */
	const runScheduledMatcherJob = async (request: RunMatcherJobRequest, observer?: MatcherJobObserver): Promise<MatcherJobExecutorResult> => {
		const result = await runMatcherJob(request, observer);
		for (const [index, partition] of result.partitions.entries()) {
			await observer?.onPartition?.({ partition, completedPartitionCount: index + 1, partitionCount: result.partitions.length });
		}
		return {
			job: result.job,
			mode: result.mode,
			partitionCount: result.partitions.length,
			executor: result.executor,
			completedAt: result.completedAt,
		};
	};
	const logEvent = vi.fn();
	const logAnalysisSummary = vi.fn();
	const setBadge = vi.fn(async () => undefined);
	const { createBackgroundRuntime } = await import('../../../lib/background/runtime/index.ts');
	const { missingUrlFailure } = await import('../../../lib/browser/permissions.ts');
	const runtime = createBackgroundRuntime({
		missingUrlFailure,
		getTab,
		executeContentScript: async () => {
			await executeScript();
		},
		createContentApiClient: () => contentApi,
		collectObservationBatch: collectExtensionObservationBatch,
		registryProvider: { getRuntimeRegistry },
		matcher: {
			cancelJob: cancelMatcherJob,
			cancelTab: cancelMatcherTab,
			touchLifecycle: touchMatcherLifecycle,
			releaseLifecycle: releaseMatcherLifecycle,
			runJob: runScheduledMatcherJob,
		},
		persistence: {
			getBestVisibleSnapshot: getBestVisibleDetectionSessionSnapshot,
			getSessionIndex: vi.fn(async () => ({ tabId: HTTP_TAB.id!, entries: [], updatedAt: 0 })),
			getLatestOriginSnapshot: vi.fn(async () => null),
			getLatestSessionSnapshot: getLatestDetectionSessionSnapshot,
			saveSnapshot: saveDetectionSessionSnapshot,
			getReplayTrace: getCachedReplayTrace,
			getReplayHistory: getCachedReplayTraceHistory,
			saveReplayTrace,
			clearStoredData: vi.fn(async () => 0),
			getStatus,
			saveMatcherJob: saveMatcherJobRecord,
			updateMatcherJob: updateMatcherJobRecord,
		},
		logEvent,
		logAnalysisSummary,
		setBadge,
	});

	return {
		api: runtime.api,
		runtime,
		contentApi,
		storage,
		mocks: {
			getTab,
			logEvent,
			logAnalysisSummary,
			timingDebug,
			sendMessage,
			analyzeSite,
			executeScript,
			cancelMatcherJob,
			cancelMatcherTab,
			touchMatcherLifecycle,
			releaseMatcherLifecycle,
			getCachedReplayTrace,
			getCachedReplayTraceHistory,
			getBestVisibleDetectionSessionSnapshot,
			getLatestDetectionSessionSnapshot,
			getStatus,
			getRuntimeRegistry,
			saveDetectionSessionSnapshot,
			runMatcherJob,
			saveMatcherJobRecord,
			saveReplayTrace,
			setBadge,
			updateMatcherJobRecord,
		},
	};
}

export function configureBackgroundApiTests(): void {
	vi.setConfig({ testTimeout: 20_000 });
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.doUnmock('wxt/browser');
		vi.doUnmock('@deepscope/detection/engine');
		vi.doUnmock('../../../lib/diagnostics/logging.ts');
		vi.resetModules();
	});
}
