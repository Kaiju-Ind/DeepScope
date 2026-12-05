import type * as observe from '../../../content/observe/index.ts';
import { timeAsyncSpan, type TimingContext } from '../../../diagnostics/timing.ts';
import type { AnalyzeVisibleTabOutput, VisibleTabIdentity } from '../../../messaging/index.ts';
import type { DetectionSessionSnapshot } from '../../../storage/session.ts';
import {
	createAnalysisOutput,
	createPendingSiteAnalysis,
	getFinding,
	getReplayHistoryForAnalysis,
	getReplayTraceForAnalysis,
	summarizeTab,
} from '../output.ts';
import { createObservationSessionTarget, createVisibleTabIdentity } from '../target.ts';
import type { BackgroundRuntimeDependencies, InspectableTab } from '../types.ts';

/** Read the result and replay needed for immediate panel responses. */
export interface Dependencies {
	readonly setBadge: BackgroundRuntimeDependencies['setBadge'];
	readonly isCurrentDocument: (target: VisibleTabIdentity) => Promise<boolean>;
	readonly logEvent: BackgroundRuntimeDependencies['logEvent'];
	readonly persistence: Pick<BackgroundRuntimeDependencies['persistence'], 'getBestVisibleSnapshot' | 'getReplayTrace' | 'getReplayHistory'>;
}

export interface Type {
	readonly getLatestVisibleDetectionSnapshot: (target: VisibleTabIdentity, timingContext: TimingContext, spanName: string) => Promise<DetectionSessionSnapshot | null>;
	readonly createQueuedAnalysisOutput: (tab: InspectableTab, snapshotStatus: AnalyzeVisibleTabOutput['snapshot']['status'], session?: observe.StateType, timingTraceId?: string) => Promise<AnalyzeVisibleTabOutput>;
}

/** Create the snapshot read and queued-response owner for one background runtime. */
export function create(dependencies: Dependencies): Type {
	const {
		getBestVisibleSnapshot: getBestVisibleDetectionSessionSnapshot,
		getReplayTrace: getCachedReplayTrace,
		getReplayHistory: getCachedReplayTraceHistory,
	} = dependencies.persistence;
	const logBackgroundEvent = dependencies.logEvent;

	/** Restore a badge only from a current cached result for the exact URL. */
	async function getLatestVisibleDetectionSnapshot(
		target: VisibleTabIdentity,
		timingContext: TimingContext,
		spanName: string,
	): Promise<DetectionSessionSnapshot | null> {
		const snapshot = await timeAsyncSpan(
			spanName,
			timingContext,
			() => getBestVisibleDetectionSessionSnapshot(target),
			(value) => ({ snapshotHit: Boolean(value), revision: value?.revision, detectionCount: value?.detectionCount }),
		);
		if (!snapshot) {
			logBackgroundEvent('visible-snapshot-miss', {
				tabId: target.tabId,
				hostname: target.hostname,
				reason: 'no-exact-session-or-matching-origin-snapshot',
				targetUrlHash: target.urlHash,
			});
		} else if (snapshot.urlHash === target.urlHash && snapshot.status !== 'stale'
			&& await dependencies.isCurrentDocument(target)) {
			// Navigation or closure can overtake the storage read.
			void dependencies.setBadge(target.tabId, snapshot.analysis.results.length, getFinding(snapshot.analysis));
		}

		return snapshot;
	}

	/**
	 * Return the best immediate response before CPU-bound matcher work finishes.
	 *
	 * Active-tab commands should start collection and matching, then return the last
	 * durable detector output instead of blocking the side panel for a full matcher job.
	 * Storage revisions from the queued matcher job become the receive stream that
	 * moves the side panel from cached output to newer partial and final detections.
	 */
	async function createQueuedAnalysisOutput(
		tab: InspectableTab,
		snapshotStatus: AnalyzeVisibleTabOutput['snapshot']['status'],
		session?: observe.StateType,
		timingTraceId?: string,
	): Promise<AnalyzeVisibleTabOutput> {
		const timingContext: TimingContext = {
			traceId: timingTraceId,
			surface: 'background',
			incognito: tab.incognito,
			details: summarizeTab(tab),
		};
		const target = createVisibleTabIdentity(tab);
		const snapshot = tab.incognito
			? null
			: await getLatestVisibleDetectionSnapshot(
				target,
				timingContext,
				'storage.get-visible-snapshot-for-queued-response',
			);
		const analysis = snapshot?.analysis ?? createPendingSiteAnalysis(tab);
		const replayTrace = snapshot && !tab.incognito
			? await timeAsyncSpan(
				'storage.get-cached-replay-trace-for-queued-response',
				timingContext,
				() => getCachedReplayTrace(snapshot.analysis.url),
				(value) => ({ replayTraceHit: Boolean(value) }),
			)
			: null;
		const replayHistory = snapshot && !tab.incognito
			? await timeAsyncSpan(
				'storage.get-replay-history-for-queued-response',
				timingContext,
				() => getCachedReplayTraceHistory(snapshot.analysis.url),
				(value) => ({ replayHistoryCount: value.length }),
			)
			: [];

		return createAnalysisOutput(
			analysis,
			snapshot ? 'hit' : snapshotStatus,
			session,
			getReplayTraceForAnalysis(replayTrace, analysis),
			getReplayHistoryForAnalysis(replayHistory, analysis),
			createObservationSessionTarget(tab, session),
			{ status: 'pending' },
			snapshot?.evidence,
		);
	}

	return { getLatestVisibleDetectionSnapshot, createQueuedAnalysisOutput };
}
