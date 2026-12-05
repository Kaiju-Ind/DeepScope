import 'fake-indexeddb/auto';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AnalyzeVisibleTabInput } from '../../lib/messaging/analysis.ts';
import type * as Database from '../../lib/scheduler/database.ts';
import { settle } from '../support/settle.ts';

const sessionId = 'analysis-cohort-session';
const target: AnalyzeVisibleTabInput['target'] = {
	windowId: 1, tabId: 7, frameId: 0, url: 'https://example.com/',
	hostname: 'example.com', originHash: 'origin', urlHash: 'same-url', incognito: false,
};
const input: AnalyzeVisibleTabInput = { target, mode: 'refresh', observe: 'none' };
const result = (message: string) => ({ ok: false as const, failure: { code: 'VALIDATION_ERROR' as const, message } });

beforeEach(async () => {
	vi.resetModules();
	await new Promise<void>((resolve, reject) => {
		const request = indexedDB.deleteDatabase('kaiju-deepscope-execution');
		request.onsuccess = () => resolve();
		request.onerror = () => reject(request.error);
	});
	vi.doMock('../../lib/scheduler/session.ts', () => ({
		createId: vi.fn(() => 'cohort-owner'),
		get: vi.fn(async () => sessionId),
	}));
});

afterEach(async () => {
	const database = await import('../../lib/scheduler/database.ts');
	await database.close();
	vi.doUnmock('../../lib/scheduler/database.ts');
	vi.doUnmock('../../lib/scheduler/session.ts');
});

it('gives an admission made during claim deletion its own completed analysis', async () => {
	const deletionCommitted = Promise.withResolvers<void>();
	const publishOld = Promise.withResolvers<void>();
	const analyzeFirst = Promise.withResolvers<ReturnType<typeof result>>();
	vi.doMock('../../lib/scheduler/database.ts', async (importOriginal) => {
		const database = await importOriginal<typeof Database>();
		return {
			...database,
			async removeClaim(...args: Parameters<typeof database.removeClaim>) {
				const removed = await database.removeClaim(...args);
				if (removed && !isFirstDeletionHeld) {
					isFirstDeletionHeld = true;
					deletionCommitted.resolve();
					await publishOld.promise;
				}
				return removed;
			},
		};
	});
	let isFirstDeletionHeld = false;
	const analysis = await import('../../lib/scheduler/analysis/index.ts');
	const prior = result('previous execution');
	const replacement = result('new execution');
	const analyze = vi.fn().mockImplementationOnce(() => analyzeFirst.promise).mockResolvedValue(replacement);
	const scheduler = analysis.create({ resolveTarget: async () => ({ ok: true, value: target }), analyze });

	const first = scheduler.analyze(input);
	await vi.waitFor(() => expect(analyze).toHaveBeenCalledTimes(1));
	analyzeFirst.resolve(prior);
	await deletionCommitted.promise;
	const second = scheduler.analyze(input);
	try {
		// Run admission scheduling while publication is paused after the real delete committed.
		await settle();
	} finally {
		publishOld.resolve();
	}
	await expect(first).resolves.toBe(prior);
	await expect(second).resolves.toBe(replacement);
	expect(analyze).toHaveBeenCalledTimes(2);
});

it('keeps a replacement row and completion when the prior admission returns after retirement', async () => {
	const priorCommitted = Promise.withResolvers<void>();
	const returnPrior = Promise.withResolvers<void>();
	const replacementCommitted = Promise.withResolvers<void>();
	let admitted = 0;
	vi.doMock('../../lib/scheduler/database.ts', async (importOriginal) => {
		const database = await importOriginal<typeof Database>();
		return {
			...database,
			async admitAnalysis(...args: Parameters<typeof database.admitAnalysis>) {
				const own = ++admitted;
				const value = await database.admitAnalysis(...args);
				if (own === 1) {
					priorCommitted.resolve();
					await returnPrior.promise;
				} else {
					replacementCommitted.resolve();
				}
				return value;
			},
			async remove(id: string) {
				// A delayed, unfenced delete must not erase the next generation's actual IDB row.
				await replacementCommitted.promise;
				await database.remove(id);
			},
		};
	});
	const database = await import('../../lib/scheduler/database.ts');
	const analysis = await import('../../lib/scheduler/analysis/index.ts');
	const replacement = result('replacement after retirement');
	const analyze = vi.fn(async () => replacement);
	const scheduler = analysis.create({ resolveTarget: async () => ({ ok: true, value: target }), analyze });

	await scheduler.reconcile();
	const first = scheduler.analyze(input);
	await priorCommitted.promise;
	const retired = scheduler.cancelTab(target.tabId);
	const second = scheduler.analyze(input);
	returnPrior.resolve();

	try {
		await expect(first).resolves.toMatchObject({ ok: false, failure: { code: 'VALIDATION_ERROR' } });
		await retired;
		await replacementCommitted.promise;
		expect(await database.listKind(sessionId, 'analysis'), 'the replacement generation still owns its durable row')
			.toHaveLength(1);
	} finally {
		scheduler.resume();
	}
	await expect(second).resolves.toBe(replacement);
	expect(analyze).toHaveBeenCalledTimes(1);
});
