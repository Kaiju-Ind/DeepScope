import { same as sameTab } from '../../../lib/messaging/identity.ts';
import type { VisibleTabIdentity } from '../../../lib/messaging/index.ts';
import type { DetectionSessionKey, DetectionSessionSnapshot } from '../../../lib/storage/session.ts';
import type { Type as Browser } from '../../browser/panel.ts';

interface Subscription {
	readonly identity: VisibleTabIdentity;
	readonly sessionKey: DetectionSessionKey | null;
	unsubscribe?: () => void;
}

function sameSession(left: DetectionSessionKey | null, right: DetectionSessionKey | null): boolean {
	if (!left || !right) return left === right;
	return left.tabId === right.tabId &&
		left.frameId === right.frameId &&
		left.documentId === right.documentId &&
		left.originHash === right.originHash;
}

/** Own the live storage listener for one mounted panel. */
export function create(
	subscribeToSnapshotRevisions: Browser['subscribeToSnapshotRevisions'],
	apply: (identity: VisibleTabIdentity, snapshot: DetectionSessionSnapshot) => void,
) {
	let current: Subscription | undefined;

	/** Revoke delivery before removing the browser listener. */
	function clearSnapshotSubscription(): void {
		const previous = current;
		current = undefined;
		previous?.unsubscribe?.();
	}

	/** Listen at the origin until the panel knows the exact document session. */
	function subscribeSnapshots(identity: VisibleTabIdentity, exactSessionKey: DetectionSessionKey | null): void {
		if (identity.incognito) {
			clearSnapshotSubscription();
			return;
		}
		if (current && sameTab(current.identity, identity) && sameSession(current.sessionKey, exactSessionKey)) return;

		clearSnapshotSubscription();
		const subscription: Subscription = { identity, sessionKey: exactSessionKey ? { ...exactSessionKey } : null };
		current = subscription;
		try {
			const unsubscribe = subscribeToSnapshotRevisions(identity, subscription.sessionKey, (snapshot) => {
				if (current === subscription) apply(identity, snapshot);
			});
			// A synchronous delivery can narrow the listener before registration returns.
			if (current === subscription) subscription.unsubscribe = unsubscribe;
			else unsubscribe();
		} catch (error) {
			if (current === subscription) current = undefined;
			throw error;
		}
	}

	return { subscribeSnapshots, clearSnapshotSubscription };
}
