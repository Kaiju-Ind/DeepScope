import type { SiteAnalysis } from '@deepscope/detection/types';
import * as replay from '@deepscope/detection/pipeline/replay';

import * as fence from '../../../../utils/fence.ts';
import type { AnalyzeVisibleTabOutput } from '../../../messaging/index.ts';
import { createDetectionStorageHash } from '../../../storage/contracts.ts';
import {
	DETECTION_SESSION_SNAPSHOT_SCHEMA_VERSION,
	type DetectionEvidenceState,
	type DetectionSessionSnapshot,
	type DetectionSessionSnapshotSource,
} from '../../../storage/session.ts';
import {
	classifySnapshotWriteRejection,
	createDetectionSessionKeyForOutput,
	getDetectionSnapshotStatus,
	getFinding,
	getSnapshotQueueKey,
	shouldAttachReplaySummaryToSnapshot,
	summarizeTab,
	toDetectionEnrichmentState,
} from '../output.ts';
import type { BackgroundRuntimeDependencies, InspectableTab } from '../types.ts';

/** Read the latest revision inside the write fence, then publish it through persistence. */
export interface Dependencies {
	readonly setBadge: BackgroundRuntimeDependencies['setBadge'];
	readonly logEvent: BackgroundRuntimeDependencies['logEvent'];
	readonly persistence: Pick<BackgroundRuntimeDependencies['persistence'], 'getLatestSessionSnapshot' | 'saveSnapshot'>;
}

export interface Type {
	readonly savePanelSnapshot: (tab: InspectableTab, output: AnalyzeVisibleTabOutput, source: DetectionSessionSnapshotSource, matcherExecutor?: DetectionSessionSnapshot['matcherExecutor'], matcherProgress?: DetectionSessionSnapshot['matcherProgress'], evidence?: DetectionEvidenceState, ownsPublication?: () => boolean) => Promise<void>;
}

/** Serialize snapshot revisions and publish their badge for one background runtime. */
export function create(dependencies: Dependencies): Type {
	const {
		getLatestSessionSnapshot: getLatestDetectionSessionSnapshot,
		saveSnapshot: saveDetectionSessionSnapshot,
	} = dependencies.persistence;
	const logBackgroundEvent = dependencies.logEvent;

	/** Background snapshot writes are serialized per exact visible session. */
	const snapshotWrites = fence.create<string>();

	/**
	 * Persist the analysis response as the side panel's storage update stream.
	 *
	 * Snapshots are the durable channel that lets an open side panel update without a
	 * polling loop and lets a reopened side panel recover state after background shutdown.
	 * Matcher callbacks test ownership again immediately before starting the storage write.
	 */
	async function savePanelSnapshot(
		tab: InspectableTab,
		output: AnalyzeVisibleTabOutput,
		source: DetectionSessionSnapshotSource,
		matcherExecutor: DetectionSessionSnapshot['matcherExecutor'] = 'unknown',
		matcherProgress?: DetectionSessionSnapshot['matcherProgress'],
		evidence?: DetectionEvidenceState,
		ownsPublication?: () => boolean,
	): Promise<void> {
		if (tab.incognito) {
			// Private results are never stored, but the badge lives only in browser
			// memory for this tab, so it still follows each published revision.
			if (ownsPublication?.() !== false) publishBadge(tab, output.analysis);
			return;
		}

		const key = createDetectionSessionKeyForOutput(tab, output);
		await snapshotWrites.run(getSnapshotQueueKey(key), async () => {
			// A matcher can lose ownership while this revision waits in the write queue.
			if (ownsPublication?.() === false) return;
			const existing = await getLatestDetectionSessionSnapshot(key);
			if (ownsPublication?.() === false) return;
			const replaySummary = shouldAttachReplaySummaryToSnapshot(output)
				? replay.summarize(output.replayTrace)
				: undefined;
			const snapshot: DetectionSessionSnapshot = {
				key,
				schemaVersion: DETECTION_SESSION_SNAPSHOT_SCHEMA_VERSION,
				revision: (existing?.revision ?? 0) + 1,
				urlHash: createDetectionStorageHash(output.analysis.url),
				hostname: output.analysis.hostname,
				status: getDetectionSnapshotStatus(output),
				source,
				updatedAt: Date.now(),
				detectionCount: output.analysis.results.length,
				...(evidence ? { evidence } : {}),
				analysis: output.analysis,
				enrichment: toDetectionEnrichmentState(output.enrichment),
				matcherExecutor,
				...(matcherProgress ? { matcherProgress } : {}),
				...(replaySummary ? { replaySummary } : {}),
			};

			const writeResult = await saveDetectionSessionSnapshot(snapshot);
			if (writeResult.accepted && ownsPublication?.() !== false) publishBadge(tab, writeResult.snapshot.analysis);
			if (!writeResult.accepted) {
				logBackgroundEvent('snapshot-write-rejected', {
					...summarizeTab(tab),
					reason: classifySnapshotWriteRejection(snapshot, writeResult.snapshot),
					revision: snapshot.revision,
					rejectedByRevision: writeResult.rejectedByRevision ?? 0,
					resultCount: snapshot.analysis.results.length,
					storedResultCount: writeResult.snapshot.analysis.results.length,
					status: snapshot.status,
					source,
				});
			}
		});
	}

	/**
	 * Show one published result on the tab's toolbar button.
	 *
	 * Called only for a revision that was just published and is still owned by
	 * its document, so the badge always matches what the panel can show. The
	 * background's badge writer orders the browser calls for each tab.
	 */
	function publishBadge(tab: InspectableTab, analysis: SiteAnalysis): void {
		void dependencies.setBadge(tab.id, analysis.results.length, getFinding(analysis));
	}

	return { savePanelSnapshot };
}
