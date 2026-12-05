import type { ObservationBatch } from '@deepscope/detection/observations';

import * as url from '../../../utils/url.ts';
import type * as observe from '../../content/observe/index.ts';
import type { ContentPageSessionSnapshotTarget, ObservationSessionTarget, VisibleTabIdentity } from '../../messaging/index.ts';
import { errorResponse, ok, type ExtensionResult } from '../../messaging/result.ts';
import { createDetectionStorageHash } from '../../storage/contracts.ts';

import type { InspectableTab, VisibleSessionId } from './types.ts';

/** Bind the top frame's full URL, origin and privacy context to the hashes used by scheduling and persistence. */
export function createVisibleTabIdentity(tab: InspectableTab): VisibleTabIdentity {
	const parsedUrl = new globalThis.URL(tab.url);
	const tabOrigin = url.getOrigin(tab.url);

	return {
		windowId: tab.windowId,
		tabId: tab.id,
		frameId: 0,
		url: tab.url,
		hostname: parsedUrl.hostname,
		originHash: createDetectionStorageHash(tabOrigin),
		urlHash: createDetectionStorageHash(tab.url),
		incognito: tab.incognito,
	};
}

/** Create an actionable target only for a session with an ID and expected document, retaining the tab's privacy context. */
export function createObservationSessionTarget(
	tab: InspectableTab,
	session?: observe.StateType,
): ObservationSessionTarget | undefined {
	if (!session?.sessionId || !session.expectedUrl) {
		return undefined;
	}

	return {
		tabId: tab.id,
		sessionId: session.sessionId,
		expectedUrl: tab.url,
		...(tab.incognito ? { incognito: true } : {}),
	};
}

/**
 * Build the content-side snapshot target from background-owned tab identity.
 *
 * The content script can observe the document, but only the background receives
 * the tab id from Chrome. Sharing the same key lets content publish revision 1
 * and background promote revision 2 for the exact same page session.
 */
export function createContentPageSessionSnapshotTarget(
	tab: InspectableTab,
	sessionId: string,
): ContentPageSessionSnapshotTarget {
	return {
		key: {
			tabId: tab.id,
			frameId: 0,
			documentId: sessionId,
			originHash: createDetectionStorageHash(url.getOrigin(tab.url)),
		},
		url: tab.url,
		urlHash: createDetectionStorageHash(tab.url),
		hostname: new globalThis.URL(tab.url).hostname,
		...(tab.incognito ? { incognito: true } : {}),
	};
}

/** Require both session ID and document URL agreement before allowing a targeted observation operation. */
export function validateObservationSessionTarget(
	actual: observe.StateType,
	expected: ObservationSessionTarget,
): ExtensionResult<void> {
	if (actual.sessionId !== expected.sessionId) {
		return errorResponse(
			'OBSERVATION_SESSION_UNAVAILABLE',
			'The requested observation session is no longer active in the target tab.',
		);
	}

	if (!actual.expectedUrl || !url.sameDocument(actual.expectedUrl, expected.expectedUrl)) {
		return errorResponse(
			'OBSERVATION_SESSION_UNAVAILABLE',
			'The visible tab navigated away from the observed document.',
		);
	}

	return ok(undefined);
}

/** Scope publication ownership to tab, top frame, session-or-document hash and URL hash. */
export function getVisibleSessionId(
	tab: InspectableTab,
	batch: ObservationBatch,
	session?: observe.StateType,
): VisibleSessionId {
	const documentId = session?.sessionId ?? createDetectionStorageHash(batch.target.url);
	const urlHash = createDetectionStorageHash(batch.target.url);
	return `${tab.id}:0:${documentId}:${urlHash}`;
}
