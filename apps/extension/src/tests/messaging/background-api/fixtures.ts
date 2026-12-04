import { buildCollectionPlan, type CollectionPlan } from '@deepscope/detection/collection/plan';
import type { ObservationBatch } from '@deepscope/detection/observations';
import type { PageSignals, SiteAnalysis } from '@deepscope/detection/types';

import { createMatcherPartitionTasks, createMatcherPipelineResult, type MatcherJobRunResult, type MatcherPartitionResult, type RunMatcherJobRequest } from '../../../lib/matcher/index.ts';
import { createDetectionStorageHash } from '../../../lib/storage/contracts.ts';
import { DETECTION_SESSION_SNAPSHOT_SCHEMA_VERSION, type DetectionSessionSnapshot } from '../../../lib/storage/session.ts';

export type TestTab = {
	id?: number;
	windowId?: number;
	url?: string;
	active?: boolean;
	incognito?: boolean;
};

export const HTTP_TAB: TestTab = {
	id: 7,
	windowId: 3,
	url: 'https://example.com/products',
	active: true,
};

export const VISIBLE_TAB_TARGET = {
	windowId: 3,
	tabId: 7,
	frameId: 0,
	url: 'https://example.com/products',
	hostname: 'example.com',
	originHash: createDetectionStorageHash('https://example.com'),
	urlHash: createDetectionStorageHash('https://example.com/products'),
	incognito: false,
} as const;

export const OBSERVATION_TARGET = {
	tabId: 7,
	sessionId: 'session-1',
	expectedUrl: 'https://example.com/products',
} as const;

export function makeSignals(overrides: Partial<PageSignals> = {}): PageSignals {
	return {
		url: 'https://example.com/products',
		hostname: 'example.com',
		html: '<html><head></head><body></body></html>',
		text: '',
		scripts: [],
		stylesheets: [],
		links: [],
		resources: [],
		requests: [],
		scriptContents: [],
		stylesheetContents: [],
		cookies: {},
		headers: {},
		meta: {},
		dom: { selectors: {} },
		storage: { localStorage: {}, sessionStorage: {} },
		jsGlobals: {},
		robotsTxt: '',
		dnsRecords: {},
		certIssuer: '',
		probeResults: [],
		collectedAt: 1_700_000_000_000,
		...overrides,
	};
}

export function makeObservationBatch(signals = makeSignals()): ObservationBatch {
	const target = {
		url: signals.url,
		hostname: signals.hostname,
	};

	return {
		target,
		interface: 'extension',
		observedAt: signals.collectedAt,
		observations: [{
			kind: 'url',
			interface: 'extension',
			collector: 'content-snapshot',
			target,
			observedAt: signals.collectedAt,
			value: signals.url,
		}],
	};
}

/** Build a deterministic matcher result without crossing extension runtime contexts. */
export function makeMatcherRunResult(request: RunMatcherJobRequest): MatcherJobRunResult {
	const partitions = createMatcherPartitionTasks({
		job: request.job,
		batch: request.batch,
		...(request.options ? { options: request.options } : {}),
	}).map((task): MatcherPartitionResult => ({
		job: task.job,
		partitionId: task.partitionId,
		kind: task.kind,
		priority: task.priority,
		observationCount: task.batch.observations.length,
		matches: [],
		diagnostics: {
			observationCount: task.batch.observations.length,
			skippedObservationCount: 0,
			candidateRuleCount: 0,
			keyedRuleCount: 0,
			fallbackRuleCount: 0,
			literalRuleCount: 0,
			literalRejectedRuleCount: 0,
			matchCount: 0,
			observationsByKind: { [task.kind]: task.batch.observations.length },
			skippedObservationsByKind: {},
			candidateRulesByKind: {},
		},
		completedAt: request.analyzedAt ?? request.batch.observedAt,
	}));
	const result = createMatcherPipelineResult({
		batch: request.batch,
		registry: request.registry,
		relationshipGraph: request.relationshipGraph,
		partitions,
		...(request.analyzedAt !== undefined ? { analyzedAt: request.analyzedAt } : {}),
		...(request.source !== undefined ? { source: request.source } : {}),
	});

	return {
		job: request.job,
		mode: request.mode,
		result,
		partitions,
		executor: 'offscreen-worker-pool',
		completedAt: request.analyzedAt ?? request.batch.observedAt,
	};
}

/**
 * Snapshot writes other than streamed partition progress, in write order.
 *
 * The matcher scheduler streams each completed partition, so a run publishes
 * `matching` progress revisions before its `recording` and final revisions. How
 * many depends on partition count and coalescing; these tests assert the
 * recording/final lifecycle, not that count.
 */
export function terminalSnapshots(save: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): DetectionSessionSnapshot[] {
	return save.mock.calls
		.map(([snapshot]) => snapshot as DetectionSessionSnapshot)
		.filter((snapshot) => snapshot.matcherProgress?.phase !== 'matching');
}

export function makeDeferred<T = void>(): {
	readonly promise: Promise<T>;
	readonly resolve: (value: T | PromiseLike<T>) => void;
	readonly reject: (reason?: unknown) => void;
} {
	let resolveDeferred: (value: T | PromiseLike<T>) => void = () => undefined;
	let rejectDeferred: (reason?: unknown) => void = () => undefined;
	const promise = new Promise<T>((resolve, reject) => {
		resolveDeferred = resolve;
		rejectDeferred = reject;
	});

	return {
		promise,
		resolve: resolveDeferred,
		reject: rejectDeferred,
	};
}

export function makeTextEnrichmentCollectionPlan(): CollectionPlan {
	return buildCollectionPlan([{
		id: 'text-tech',
		name: 'Text Tech',
		website: 'https://text.example',
		categories: ['unknown'],
		rules: [{ kind: 'text', pattern: /text-tech/ }],
	}]);
}

export function makeSourceEnrichmentCollectionPlan(): CollectionPlan {
	return buildCollectionPlan([{
		id: 'source-tech',
		name: 'Source Tech',
		website: 'https://source.example',
		categories: ['unknown'],
		rules: [
			{ kind: 'scriptContent', pattern: /source-script/ },
			{ kind: 'stylesheetContent', pattern: /source-style/ },
		],
	}]);
}

export function makeMultiSurfaceEnrichmentCollectionPlan(): CollectionPlan {
	const plan = makeTextEnrichmentCollectionPlan();
	return {
		...plan,
		enrichment: {
			...plan.enrichment,
			htmlProbeList: [{
				technologyId: 'html-tech',
				ruleIndex: 0,
				source: 'html-tech',
				flags: '',
			}],
		},
	};
}

export function makeAnalysis(signals = makeSignals()): SiteAnalysis {
	return {
		url: signals.url,
		hostname: signals.hostname,
		analyzedAt: signals.collectedAt,
		source: 'fresh',
		results: [],
		errors: [],
	};
}

export function makeDetectionSnapshotFromAnalysis(analysis: SiteAnalysis): DetectionSessionSnapshot {
	return {
		key: {
			tabId: VISIBLE_TAB_TARGET.tabId,
			frameId: VISIBLE_TAB_TARGET.frameId,
			documentId: 'document-1',
			originHash: VISIBLE_TAB_TARGET.originHash,
		},
		schemaVersion: DETECTION_SESSION_SNAPSHOT_SCHEMA_VERSION,
		revision: 1,
		urlHash: VISIBLE_TAB_TARGET.urlHash,
		hostname: analysis.hostname,
		status: 'complete',
		source: analysis.source === 'cache' ? 'cache' : 'background',
		updatedAt: analysis.analyzedAt,
		detectionCount: analysis.results.length,
		analysis,
		enrichment: { status: 'not-needed' },
		matcherExecutor: 'unknown',
	};
}
