import { describe, expect, it, vi } from 'vitest';

import { ok } from '../../../lib/messaging/result.ts';
import { createDetectionStorageHash } from '../../../lib/storage/contracts.ts';
import { HTTP_TAB, VISIBLE_TAB_TARGET, makeAnalysis, makeObservationBatch } from './fixtures.ts';
import { configureBackgroundApiTests, loadBackgroundApiHarness } from './harness.ts';

configureBackgroundApiTests();

describe('background visible-tab identity', { concurrent: false }, () => {
	it('returns the visible tab identity without contacting the content script', async () => {
		const collectObservationBatch = vi.fn(async (_input: unknown) => ok({ batch: makeObservationBatch() }));
		const harness = await loadBackgroundApiHarness({ tab: HTTP_TAB, contentApi: { collectObservationBatch } });

		await expect(harness.api.getVisibleTabIdentity({ tabId: 7, windowId: 3 })).resolves.toMatchObject({
			ok: true,
			value: {
				windowId: 3,
				tabId: 7,
				frameId: 0,
				url: HTTP_TAB.url,
				hostname: 'example.com',
				originHash: createDetectionStorageHash('https://example.com'),
				urlHash: createDetectionStorageHash(HTTP_TAB.url!),
				incognito: false,
			},
		});
		expect(collectObservationBatch).not.toHaveBeenCalled();
		expect(harness.mocks.getRuntimeRegistry).not.toHaveBeenCalled();
	});

	it('rejects an explicit tab id after that tab becomes inactive', async () => {
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, active: false } });

		await expect(harness.api.getVisibleTabIdentity({ tabId: 7, windowId: 3 })).resolves.toMatchObject({
			ok: false,
			failure: { code: 'NO_ACTIVE_TAB' },
		});
	});

	it('resolves persisted hashed scheduler identity against an inactive exact document', async () => {
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, active: false } });

		await expect(harness.runtime.resolveScheduledTab({
			windowId: 3,
			tabId: 7,
			frameId: 0,
			urlHash: createDetectionStorageHash(HTTP_TAB.url!),
		})).resolves.toMatchObject({
			ok: true,
			value: { url: HTTP_TAB.url, tabId: 7 },
		});
	});

	it('rejects persisted scheduler identity after navigation changes its URL hash', async () => {
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, active: false, url: 'https://example.com/other' } });

		await expect(harness.runtime.resolveScheduledTab({
			windowId: 3,
			tabId: 7,
			frameId: 0,
			urlHash: createDetectionStorageHash(HTTP_TAB.url!),
		})).resolves.toMatchObject({
			ok: false,
			failure: { code: 'VALIDATION_ERROR' },
		});
	});

	it('keeps public analysis visibility-scoped while scheduler work can continue on the exact inactive document', async () => {
		const cachedAnalysis = makeAnalysis();
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, active: false },
			cachedAnalysis,
		});
		const input = { target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none' } as const;

		await expect(harness.api.analyzeVisibleTab(input)).resolves.toMatchObject({
			ok: false,
			failure: { code: 'NO_ACTIVE_TAB' },
		});
		await expect(harness.runtime.analyzeScheduledTab(input)).resolves.toMatchObject({
			ok: true,
			value: { analysis: cachedAnalysis, snapshot: { status: 'hit' } },
		});
	});

	// A full-page surface pinned to one tab is itself the active tab, so the tab it
	// inspects is inactive. Only an explicit `pinned` request may target it.
	it('accepts an inactive target only when the surface is pinned to that tab', async () => {
		const cachedAnalysis = makeAnalysis();
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, active: false }, cachedAnalysis });

		await expect(harness.api.getVisibleTabIdentity({ tabId: 7, windowId: 3 })).resolves.toMatchObject({
			ok: false,
			failure: { code: 'NO_ACTIVE_TAB' },
		});
		await expect(harness.api.getVisibleTabIdentity({ tabId: 7, windowId: 3, follow: 'pinned' })).resolves.toMatchObject({
			ok: true,
			value: { tabId: 7, windowId: 3, urlHash: VISIBLE_TAB_TARGET.urlHash },
		});
		await expect(harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'snapshot-first', observe: 'none', follow: 'pinned' }))
			.resolves.toMatchObject({ ok: true, value: { analysis: cachedAnalysis, snapshot: { status: 'hit' } } });
	});

	it('still validates window and document identity for a pinned target', async () => {
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, active: false, url: 'https://example.com/other' } });

		await expect(harness.api.getVisibleTabIdentity({ tabId: 7, windowId: 9, follow: 'pinned' })).resolves.toMatchObject({
			ok: false,
			failure: { code: 'NO_ACTIVE_TAB' },
		});
		await expect(harness.api.analyzeVisibleTab({ target: VISIBLE_TAB_TARGET, mode: 'refresh', observe: 'none', follow: 'pinned' }))
			.resolves.toMatchObject({ ok: false, failure: { code: 'VALIDATION_ERROR' } });
	});

	it('keeps a pinned private target out of durable storage', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, active: false, incognito: true }, matcherPersistence: 'browser',
		});

		await expect(harness.api.analyzeVisibleTab({
			target: { ...VISIBLE_TAB_TARGET, incognito: true }, mode: 'refresh', observe: 'none', follow: 'pinned',
		})).resolves.toMatchObject({ ok: true });
		await vi.waitFor(() => expect(harness.mocks.logEvent).toHaveBeenCalledWith('matcher-job-complete', expect.anything()));
		expect(harness.storage.local.set).not.toHaveBeenCalled();
		expect(harness.mocks.saveDetectionSessionSnapshot).not.toHaveBeenCalled();
	});

	it('rejects scheduler work after the tab navigates away from its durable document identity', async () => {
		const harness = await loadBackgroundApiHarness({
			tab: { ...HTTP_TAB, active: false, url: 'https://example.com/other' },
			cachedAnalysis: makeAnalysis(),
		});

		await expect(harness.runtime.analyzeScheduledTab({
			target: VISIBLE_TAB_TARGET,
			mode: 'snapshot-first',
			observe: 'none',
		})).resolves.toMatchObject({
			ok: false,
			failure: { code: 'VALIDATION_ERROR' },
		});
	});

	it('rejects a tab that moved out of the side-panel window', async () => {
		const harness = await loadBackgroundApiHarness({ tab: { ...HTTP_TAB, windowId: 4 } });

		await expect(harness.api.getVisibleTabIdentity({ tabId: 7, windowId: 3 })).resolves.toMatchObject({
			ok: false,
			failure: { code: 'NO_ACTIVE_TAB' },
		});
	});
});
