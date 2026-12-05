import type { DetectionSessionKey, DetectionSessionSnapshot } from "../../lib/storage/session.ts";

import { browser } from 'wxt/browser';
import type { VisibleTabIdentity, AnalysisEnrichmentState, AnalyzeVisibleTabOutput } from "../../lib/messaging/index.ts";
import { filterReplayHistoryForAnalysis, isDetectionReplayTraceForAnalysis } from "@deepscope/detection/pipeline";
import * as replay from '@deepscope/detection/pipeline/replay';

import { browserDetectionPersistence } from "../../lib/persistence/index.ts";
import type { DetectionReplayStore, DetectionSnapshotReader } from "../../lib/persistence/index.ts";
import { DETECTION_SESSION_SNAPSHOT_PREFIX, STORAGE_LIMITS, getContentSessionLifecycleKey, getAnalysisResponseKey, getDetectionOriginSnapshotKey, getDetectionSessionSnapshotKey } from "../../lib/storage/contracts.ts";
import type { VisibleRevision } from "../model/revision.ts";

/** Handler invoked when storage publishes a matching snapshot revision. */
export type SnapshotRevisionHandler = (snapshot: DetectionSessionSnapshot) => void;

/** Cleanup callback for removing the side panel's storage change listener. */
export type SnapshotUnsubscribe = () => void;

/** Persistence capabilities required to hydrate side panel snapshot state. */
export type SnapshotPersistence = Pick<
  DetectionSnapshotReader,
  'getSessionIndex' | 'getLatestSessionSnapshot' | 'getLatestOriginSnapshot'
> & Pick<DetectionReplayStore, 'getReplayTrace' | 'getReplayHistory'>;

/** Stored analysis source that can paint the side panel before background analysis runs. */
export type StoredAnalysisSource = 'session-snapshot' | 'origin-snapshot';

/**
 * Stored detector output that can be rendered during side panel startup.
 *
 * Origin snapshots are the side panel's startup stream because they carry revision,
 * enrichment, executor, and replay summary state. Analysis-snapshot response records stay as a lower-level persistence detail and no longer
 * drive first paint.
 */
export type StoredAnalysisResult = {
  /** Storage path that produced the analysis shown in the side panel. */
  readonly source: StoredAnalysisSource;
  /** Panel-visible revision derived from storage state. */
  readonly revision: VisibleRevision;
  /** Normalized analysis output safe for current side panel rendering. */
  readonly analysis: AnalyzeVisibleTabOutput['analysis'];
  /** Snapshot revision used when the storage-backed stream already has state. */
  readonly snapshot?: DetectionSessionSnapshot;
  /** Optional content-owned lifecycle revision for the same exact session. */
  readonly lifecycleSnapshot?: DetectionSessionSnapshot;
  /** Latest replay trace for the stored analysis, when replay storage has one. */
  readonly replayTrace?: AnalyzeVisibleTabOutput['replayTrace'];
  /** Recent replay runs for the stored analysis origin. */
  readonly replayHistory?: AnalyzeVisibleTabOutput['replayHistory'];
};

/**
 * Get the best stored detector result for the active side panel target.
 *
 * Incognito tabs skip persistent storage reads for the same reason they skip
 * writes: visible state should come from the live page command, not from durable
 * records that can outlive the private browsing context.
 */
export async function getStoredAnalysis(
  identity: VisibleTabIdentity,
  persistence: SnapshotPersistence = browserDetectionPersistence,
): Promise<StoredAnalysisResult | null> {
  if (identity.incognito) {
    return null;
  }

  const storedSnapshot = await getStoredVisibleSnapshot(identity, persistence);
  if (
    !storedSnapshot ||
    !isSnapshotForActiveTab(identity, storedSnapshot.snapshot) ||
    !isDetectorStartupSnapshot(storedSnapshot.snapshot)
  ) {
    return null;
  }

  const replayState = await getStoredReplayState(storedSnapshot.snapshot.analysis, persistence);
  const stored = {
    source: storedSnapshot.source,
    analysis: storedSnapshot.snapshot.analysis,
    snapshot: storedSnapshot.snapshot,
    ...(storedSnapshot.lifecycleSnapshot ? { lifecycleSnapshot: storedSnapshot.lifecycleSnapshot } : {}),
    ...replayState,
  };
  return { ...stored, revision: createStoredVisibleRevision(stored) };
}

type StoredVisibleSnapshot = {
	readonly source: StoredAnalysisSource;
	readonly snapshot: DetectionSessionSnapshot;
  readonly lifecycleSnapshot?: DetectionSessionSnapshot;
};

/** Prefer exact session snapshots for the visible tab, falling back to old origin pointers. */
async function getStoredVisibleSnapshot(
  identity: VisibleTabIdentity,
  persistence: SnapshotPersistence,
): Promise<StoredVisibleSnapshot | null> {
	const index = await persistence.getSessionIndex(identity.tabId);
  const exactSnapshots: StoredVisibleSnapshot[] = [];

	for (const entry of index.entries) {
		if (entry.key.frameId !== identity.frameId || entry.urlHash !== identity.urlHash) {
			continue;
		}

    const [snapshot, lifecycleSnapshot] = await Promise.all([
      persistence.getLatestSessionSnapshot(entry.key),
      getLatestContentSessionLifecycleSnapshot(entry.key),
    ]);
		if (snapshot && isSnapshotForActiveTab(identity, snapshot) && isDetectorStartupSnapshot(snapshot)) {
      exactSnapshots.push({
        source: 'session-snapshot',
        snapshot,
        ...(lifecycleSnapshot && isSnapshotForActiveTab(identity, lifecycleSnapshot)
          ? { lifecycleSnapshot }
          : {}),
      });
		}
	}

	const newestExactSnapshot = exactSnapshots
    .sort((left, right) =>
      getStoredVisibleSnapshotUpdatedAt(right) - getStoredVisibleSnapshotUpdatedAt(left) ||
      right.snapshot.revision - left.snapshot.revision,
    )[0];
	if (newestExactSnapshot) {
    return newestExactSnapshot;
	}

  const originSnapshot = await persistence.getLatestOriginSnapshot(identity.originHash);
	return originSnapshot ? { source: 'origin-snapshot', snapshot: originSnapshot } : null;
}

/**
 * Get replay data next to startup analysis so explanations survive side panel reopen.
 *
 * Snapshots keep only a compact replay summary to avoid duplicating full traces
 * across every visible revision. The side panel can still recover the newest full
 * trace and bounded history from the dedicated replay storage namespace before
 * the background service worker has to start a fresh analysis command.
 */
async function getStoredReplayState(
  analysis: AnalyzeVisibleTabOutput['analysis'],
  persistence: SnapshotPersistence,
): Promise<Pick<StoredAnalysisResult, 'replayTrace' | 'replayHistory'>> {
  const [replayTrace, replayHistory] = await Promise.all([
    persistence.getReplayTrace(analysis.url),
    persistence.getReplayHistory(analysis.url),
  ]);
  const matchingReplayTrace = replayTrace && isDetectionReplayTraceForAnalysis(replayTrace, analysis)
    ? replayTrace
    : undefined;
  const matchingReplayHistory = filterReplayHistoryForAnalysis(replayHistory, analysis);

  return {
    ...(matchingReplayTrace ? { replayTrace: matchingReplayTrace } : {}),
    ...(matchingReplayHistory.length ? { replayHistory: matchingReplayHistory } : {}),
  };
}

/** Detector-owned or detection-bearing snapshots are safe as the first side panel paint. */
function isDetectorStartupSnapshot(snapshot: DetectionSessionSnapshot): boolean {
  if (snapshot.source === 'background' || snapshot.source === 'cache') {
    return true;
  }

  return snapshot.detectionCount > 0;
}

/**
 * Convert stored side panel state into the existing analysis response shape.
 *
 * Reusing `AnalyzeVisibleTabOutput` lets the side panel keep one rendering path while
 * separating storage-first display from the later background command that starts
 * synchronization or observation work.
 */
export function createStoredAnalysisOutput(stored: StoredAnalysisResult): AnalyzeVisibleTabOutput {
  return {
    analysis: stored.revision.analysis,
    snapshot: { ...stored.revision.snapshot },
    ...(stored.revision.replayTrace ? { replayTrace: stored.revision.replayTrace } : {}),
    ...(stored.revision.replayHistory ? { replayHistory: stored.revision.replayHistory } : {}),
    ...(stored.revision.enrichment ? { enrichment: stored.revision.enrichment } : {}),
    ...(stored.revision.evidence ? { evidence: stored.revision.evidence } : {}),
  };
}

/** Convert stored snapshot state into the side panel's revision model. */
export function createStoredVisibleRevision(stored: Omit<StoredAnalysisResult, 'revision'>): VisibleRevision {
  const lifecycleSnapshot = stored.lifecycleSnapshot ?? stored.snapshot;
  const replaySummary = replay.describes(stored.snapshot?.replaySummary, stored.analysis)
    ? stored.snapshot?.replaySummary
    : undefined;

  return {
    source: 'snapshot',
    analysis: stored.analysis,
    snapshot: {
      status: 'hit',
      key: getAnalysisResponseKey(stored.analysis.url),
      expiresAt: stored.analysis.analyzedAt + STORAGE_LIMITS.analysisTtlMs,
    },
    ...(stored.replayTrace ? { replayTrace: stored.replayTrace } : {}),
    ...(stored.replayHistory ? { replayHistory: stored.replayHistory } : {}),
    ...(replaySummary ? { replaySummary } : {}),
    ...(stored.snapshot?.matcherProgress ? { matcherProgress: stored.snapshot.matcherProgress } : {}),
    ...(stored.snapshot?.evidence ? { evidence: stored.snapshot.evidence } : {}),
    ...(lifecycleSnapshot ? {
      sessionSnapshotStatus: lifecycleSnapshot.status,
      sessionSnapshotSource: lifecycleSnapshot.source,
      enrichment: toAnalysisEnrichmentState(lifecycleSnapshot),
      updatedAt: lifecycleSnapshot.updatedAt,
    } : {}),
  };
}

/** Only exact visible-tab snapshots can update the open side panel's visible current-tab result. */
export function isSnapshotForActiveTab(identity: VisibleTabIdentity, snapshot: DetectionSessionSnapshot): boolean {
	return (
		snapshot.key.tabId === identity.tabId &&
		snapshot.key.frameId === identity.frameId &&
		snapshot.key.originHash === identity.originHash &&
		snapshot.urlHash === identity.urlHash
	);
}


/**
 * Subscribe the open side panel to snapshot revisions for its visible tab.
 *
 * Until the document session is known, accept a matching session write as well
 * as the origin pointer. The pointer can still favor a richer snapshot from a
 * different page on the same origin. After narrowing, watch the exact session.
 */
export function subscribeToSnapshotRevisions(
  identity: VisibleTabIdentity,
  exactSessionKey: DetectionSessionKey | null,
  onRevision: SnapshotRevisionHandler,
): SnapshotUnsubscribe {
  const storageKeys = exactSessionKey
    ? [
      getDetectionSessionSnapshotKey(exactSessionKey),
      getContentSessionLifecycleKey(exactSessionKey),
    ]
    : [getDetectionOriginSnapshotKey(identity.originHash)];
  /** Accept only local-storage revisions for the currently subscribed document and deliver at most one matching change per event. */
  const listener = (changes: Record<string, { readonly newValue?: unknown }>, areaName: string): void => {
		if (areaName !== 'local') return;
    const keys = exactSessionKey ? storageKeys : [
      ...Object.keys(changes).filter((key) => key.startsWith(DETECTION_SESSION_SNAPSHOT_PREFIX)),
      ...storageKeys,
    ];
    for (const storageKey of keys) {
      const snapshot = changes[storageKey]?.newValue;
      if (!isDetectionSessionSnapshot(snapshot) || !isSnapshotForActiveTab(identity, snapshot)) continue;
      if (storageKey.startsWith(DETECTION_SESSION_SNAPSHOT_PREFIX) &&
          storageKey !== getDetectionSessionSnapshotKey(snapshot.key)) continue;
      onRevision(snapshot);
      break;
    }
	};

  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

/** Compare revisions without assuming all storage writes share one document id. */
export function isNewerSnapshotRevision(current: DetectionSessionSnapshot | null, next: DetectionSessionSnapshot): boolean {
  if (!current) return true;
  if (
    current.key.tabId === next.key.tabId &&
    current.key.frameId === next.key.frameId &&
    current.key.documentId === next.key.documentId
  ) {
    return next.revision > current.revision;
  }

  return next.updatedAt > current.updatedAt;
}

/** Project stored enrichment status into the panel response without exposing storage-owned mutable state. */
function toAnalysisEnrichmentState(snapshot: DetectionSessionSnapshot): AnalysisEnrichmentState | undefined {
  return {
    status: snapshot.enrichment.status,
    ...(snapshot.enrichment.completedAt ? { completedAt: snapshot.enrichment.completedAt } : {}),
    ...(snapshot.enrichment.reason ? { reason: snapshot.enrichment.reason } : {}),
  };
}

/** Use the newest detector or content-lifecycle timestamp when ordering a combined visible result. */
function getStoredVisibleSnapshotUpdatedAt(snapshot: StoredVisibleSnapshot): number {
	return Math.max(snapshot.snapshot.updatedAt, snapshot.lifecycleSnapshot?.updatedAt ?? 0);
}

/** Read the separate content lifecycle key and reject values missing the expected snapshot envelope. */
async function getLatestContentSessionLifecycleSnapshot(
  key: DetectionSessionKey,
): Promise<DetectionSessionSnapshot | null> {
  const storageKey = getContentSessionLifecycleKey(key);
  const raw = await browser.storage.local.get(storageKey);
  const value = raw[storageKey];

  return isDetectionSessionSnapshot(value) ? value : null;
}

/** Check the minimum persisted envelope fields before treating a storage event as a snapshot; this is not full schema validation. */
function isDetectionSessionSnapshot(value: unknown): value is DetectionSessionSnapshot {
  return (
    typeof value === 'object' &&
    value !== null &&
    'schemaVersion' in value &&
    'key' in value &&
    'urlHash' in value &&
    'hostname' in value &&
    'analysis' in value &&
    'detectionCount' in value &&
    'updatedAt' in value
  );
}
