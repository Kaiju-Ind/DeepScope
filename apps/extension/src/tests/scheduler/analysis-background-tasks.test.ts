import { afterEach, describe, expect, it, vi } from 'vitest';

import { EXECUTION_SCHEMA_VERSION, type AnalysisWorkType } from "../../lib/scheduler/schema.ts";
import { settle } from "../support/settle.ts";

/** One claimed foreground analysis that the mocked database hands out once. */
function foregroundWork(): AnalysisWorkType {
	return {
		schemaVersion: EXECUTION_SCHEMA_VERSION,
		id: 'foreground',
		kind: 'analysis',
		browserSessionId: 'browser-session-1',
		windowId: 1,
		tabId: 7,
		priority: 'foreground',
		priorityRank: 1,
		state: 'claimed',
		createdAt: 1,
		updatedAt: 1,
		attempt: 1,
		claimOwner: 'analysis-owner',
		claimToken: 'claim-foreground',
		frameId: 0,
		originHash: 'origin',
		urlHash: 'url',
		mode: 'refresh',
		observe: 'none',
		source: 'automatic',
	};
}

async function load({ hasDurableBackground = false } = {}) {
	vi.resetModules();
	let foregroundQueued = true;
	let backgroundQueued = hasDurableBackground;
	const order: string[] = [];
	vi.doMock('../../lib/scheduler/database.ts', () => ({
		claim: vi.fn(async (input: { minPriorityRank?: number }) => {
			if (foregroundQueued && (input.minPriorityRank ?? 0) <= 1) {
				foregroundQueued = false;
				return foregroundWork();
			}
			if (backgroundQueued && input.minPriorityRank === 2) {
				backgroundQueued = false;
				return {
					...foregroundWork(),
					id: 'durable-background',
					tabId: 8,
					priority: 'background',
					priorityRank: 2,
					claimToken: 'claim-background',
				};
			}
			return undefined;
		}),
		removeClaim: vi.fn(async () => true),
		removeTabKind: vi.fn(async () => []),
		recoverClaims: vi.fn(async () => []),
		removeOtherSessions: vi.fn(async () => 0),
	}));
	vi.doMock('../../lib/scheduler/session.ts', () => ({
		createId: vi.fn(() => 'analysis-owner'),
		get: vi.fn(async () => 'browser-session-1'),
	}));
	const analysis = await import('../../lib/scheduler/analysis/index.ts');
	const log = vi.fn();
	const scheduler = analysis.create({
		resolveTarget: vi.fn(async (work: AnalysisWorkType) => ({
			ok: true as const,
			value: {
				tabId: work.tabId, windowId: work.windowId, frameId: 0, url: 'https://example.com/',
				hostname: 'example.com', originHash: 'origin', urlHash: 'url', incognito: false,
			},
		})),
		analyze: vi.fn(async ({ target }) => {
			order.push(target.tabId === 8 ? 'durable-background-analysis' : 'foreground-analysis');
			return { ok: false as const, failure: { code: 'VALIDATION_ERROR' as const, message: 'fixture' } };
		}),
		log,
	});
	return { scheduler, order, log };
}

afterEach(() => {
	vi.doUnmock('../../lib/scheduler/database.ts');
	vi.doUnmock('../../lib/scheduler/session.ts');
	vi.resetModules();
});

describe('analysis scheduler background tasks', { concurrent: false }, () => {
	it('runs live observation refreshes behind foreground analyses on the same lane', async () => {
		const { scheduler, order } = await load();
		await scheduler.reconcile();

		const refresh = scheduler.runBackground({ key: 'refresh:7', tabId: 7, run: async () => { order.push('refresh'); } });
		const duplicate = scheduler.runBackground({ key: 'refresh:7', tabId: 7, run: async () => { order.push('duplicate'); } });
		scheduler.resume();
		await Promise.all([refresh, duplicate]);

		expect(order).toEqual(['foreground-analysis', 'refresh']);
	});

	it('gives durable background analysis a turn during a continuing refresh chain', async () => {
		const { scheduler, order } = await load({ hasDurableBackground: true });
		await scheduler.reconcile();

		const refreshCount = 12;
		const queuedRefreshes: Promise<void>[] = [];
		const lastRefresh = Promise.withResolvers<void>();
		function enqueueRefresh(index: number): void {
			queuedRefreshes.push(scheduler.runBackground({
				key: 'refresh:7',
				tabId: 7,
				async run() {
					order.push(`refresh:${index}`);
					if (index + 1 < refreshCount) enqueueRefresh(index + 1);
					else lastRefresh.resolve();
				},
			}));
		}
		enqueueRefresh(0);
		scheduler.resume();
		await lastRefresh.promise;
		await Promise.all(queuedRefreshes);
		await vi.waitFor(() => expect(order).toContain('durable-background-analysis'));

		expect(order[0]).toBe('foreground-analysis');
		expect(order.indexOf('durable-background-analysis'), 'durable work receives a turn after at most eight refreshes')
			.toBeLessThanOrEqual(9);
		expect(order.filter((entry) => entry.startsWith('refresh:'))).toHaveLength(refreshCount);
	});

	it('queues another refresh for the same key once the running refresh took its turn', async () => {
		const { scheduler, order } = await load();
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const first = scheduler.runBackground({
			key: 'refresh:7',
			tabId: 7,
			async run() {
				order.push('first');
				started.resolve();
				await release.promise;
			},
		});
		await started.promise;

		const next = scheduler.runBackground({ key: 'refresh:7', tabId: 7, run: async () => { order.push('next'); } });
		const duplicate = scheduler.runBackground({ key: 'refresh:7', tabId: 7, run: async () => { order.push('duplicate'); } });
		release.resolve();
		await Promise.all([first, next, duplicate]);

		expect(next).toBe(duplicate);
		expect(next).not.toBe(first);
		expect(order).toEqual(['foreground-analysis', 'first', 'next']);
	});

	it('reports a failed refresh to its caller and keeps the lane running', async () => {
		const { scheduler, order, log } = await load();
		const failure = new Error('refresh failed');

		await expect(scheduler.runBackground({ key: 'bad', tabId: 7, run: async () => { throw failure; } })).rejects.toBe(failure);
		await scheduler.runBackground({ key: 'good', tabId: 7, run: async () => { order.push('good'); } });

		expect(order).toContain('good');
		expect(log).toHaveBeenCalledWith('scheduler-background-task-failed', expect.objectContaining({ key: 'bad', errorType: 'Error' }));
	});

	it('drops a queued refresh when its tab is canceled', async () => {
		const { scheduler, order } = await load();
		await scheduler.reconcile();
		const refresh = scheduler.runBackground({ key: 'refresh:8', tabId: 8, run: async () => { order.push('refresh'); } });

		await scheduler.cancelTab(8);
		scheduler.resume();
		await refresh;
		await settle();

		expect(order).not.toContain('refresh');
	});
});
