import { createHarness, summarize, waitFor } from '../harness.ts';
import type { Tab } from '../types.ts';

/** Run last because restoring revoked host permission requires a user gesture. */
export async function verify(harness: ReturnType<typeof createHarness>, origin: string, wpTab: Tab, go: (id: number, url: string) => Promise<unknown>) {
	const { ext, tabState, waitForResults, record } = harness;
	// Runs last: restoring access requires a user gesture.
	const allowedUrl = `${origin}/wp.html?perm=1`;
	const deniedUrl = `${origin}/wp.html?perm=0`;
	const before = Date.now();
	await go(wpTab.id, allowedUrl);
	const allowed = await waitForResults(wpTab.id, before, { url: allowedUrl, expect: ['WordPress'] });
	if (allowed.timedOut) {
		record('host-permission-revoked', false, { phase: 'confirm-access', ...summarize(allowed.state, true) });
		return;
	}

	const removed = await ext(`async () => browser.permissions.remove({ origins: ['http://*/*', 'https://*/*'] })`);
	const contains = await ext(`async () => browser.permissions.contains({ origins: ['http://127.0.0.1/*'] })`);
	if (removed !== true || contains !== false) {
		record('host-permission-revoked', false, { phase: 'remove-access', removed, contains });
		return;
	}

	const since = Date.now();
	await go(wpTab.id, deniedUrl);
	const outcome = await waitFor(async () => {
		const state = await tabState(wpTab.id, since);
		const denied = state.events.some((event) => event.tabId === wpTab.id && event.surface === 'background' && event.code === 'PERMISSION_DENIED');
		return { done: denied && state.badge === '' && state.snapshotUrl !== deniedUrl, state, denied };
	}, 10_000);
	record('host-permission-revoked', !outcome.timedOut, {
		phase: 'scan-without-access', removed, contains, denied: outcome.denied, ...summarize(outcome.state, outcome.timedOut),
	});

}
