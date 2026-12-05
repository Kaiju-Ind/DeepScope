import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AnalyzeVisibleTabInput } from "../../lib/messaging/analysis.ts";
import { EXECUTION_SCHEMA_VERSION, type AnalysisWorkType } from "../../lib/scheduler/schema.ts";
import { settle } from "../support/settle.ts";

function input(): AnalyzeVisibleTabInput {
	return {
		target: {
			windowId: 1,
			tabId: 7,
			frameId: 0,
			url: 'https://example.com/',
			hostname: 'example.com',
			originHash: 'origin',
			urlHash: 'same-document',
			incognito: false,
		},
		mode: 'refresh',
		observe: 'none',
	};
}


afterEach(() => {
	vi.doUnmock('../../lib/scheduler/database.ts');
	vi.doUnmock('../../lib/scheduler/session.ts');
	vi.resetModules();
});

describe('analysis claim fencing', { concurrent: false }, () => {
	it('does not settle a valid analysis when an equivalent admission fails', async () => {
		const admissionError = new Error('Storage transaction failed for the second caller.');
		const outcome = { ok: false as const, failure: { code: 'VALIDATION_ERROR' as const, message: 'owned execution result' } };
		const finishExecution = Promise.withResolvers<typeof outcome>();
		let queued: AnalysisWorkType | undefined;
		const admitAnalysis = vi.fn(async (work: AnalysisWorkType) => {
			queued = work;
			return { accepted: true as const, created: true, work };
		});
		vi.doMock('../../lib/scheduler/database.ts', () => ({
			admitAnalysis,
			claim: vi.fn(async () => {
				const work = queued;
				if (!work) return undefined;
				queued = undefined;
				return { ...work, state: 'claimed', claimOwner: 'analysis-owner', claimToken: 'owned-claim' };
			}),
			removeClaim: vi.fn(async () => true),
		}));
		vi.doMock('../../lib/scheduler/session.ts', () => ({
			createId: vi.fn(() => 'analysis-owner'),
			get: vi.fn(async () => 'browser-session'),
		}));

		const analysis = await import('../../lib/scheduler/analysis/index.ts');
		const analyze = vi.fn(async () => await finishExecution.promise);
		const resolveTarget = vi.fn(async () => ({ ok: true as const, value: input().target }));
		const scheduler = analysis.create({ resolveTarget, analyze });

		let firstSettled = false;
		const first = scheduler.analyze(input()).then((result) => {
			firstSettled = true;
			return result;
		});
		try {
			await vi.waitFor(() => expect(analyze).toHaveBeenCalledTimes(1));
			admitAnalysis.mockRejectedValueOnce(admissionError);
			await expect(scheduler.analyze(input(), 'automatic')).resolves.toMatchObject({
				ok: false, failure: { code: 'UNKNOWN', message: admissionError.message },
			});
			await settle();
			expect(firstSettled, 'the first claim still owns its completion').toBe(false);
		} finally {
			finishExecution.resolve(outcome);
			await first;
		}
		await expect(first).resolves.toBe(outcome);
		expect(analyze).toHaveBeenCalledTimes(1);
	});

	it('settles equivalent callers together without letting an old claim resolve reused work', async () => {
		let durable: AnalysisWorkType | undefined;
		let claimSequence = 0;
		const removeClaim = vi.fn(async (id: string, token: string) => {
			if (!durable || durable.id !== id || durable.claimToken !== token) return false;
			durable = undefined;
			return true;
		});
		const admitAnalysis = vi.fn(async (work: AnalysisWorkType) => {
			if (durable) return { accepted: true as const, created: false, work: durable };
			durable = work;
			return { accepted: true as const, created: true, work };
		});
		vi.doMock('../../lib/scheduler/database.ts', () => ({
			admitAnalysis,
			claim: vi.fn(async () => {
				if (!durable || durable.state !== 'queued') return undefined;
				claimSequence += 1;
				durable = {
					...durable,
					schemaVersion: EXECUTION_SCHEMA_VERSION,
					state: 'claimed',
					attempt: durable.attempt + 1,
					claimOwner: 'analysis-owner',
					claimToken: `claim-${claimSequence}`,
				};
				return durable;
			}),
			recoverClaims: vi.fn(async () => []),
			remove: vi.fn(async (id: string) => {
				if (durable?.id === id) durable = undefined;
			}),
			removeClaim,
			removeOtherSessions: vi.fn(async () => 0),
			removeTabKind: vi.fn(async (_sessionId: string, tabId: number) => {
				if (!durable || durable.tabId !== tabId) return [];
				const removed = [durable];
				durable = undefined;
				return removed;
			}),
			reprioritizeWindow: vi.fn(async () => 0),
			setPriority: vi.fn(async () => true),
		}));
		vi.doMock('../../lib/scheduler/session.ts', () => ({
			createId: vi.fn(() => 'analysis-owner'),
			get: vi.fn(async () => 'browser-session'),
		}));

		const analysis = await import('../../lib/scheduler/analysis/index.ts');
		let finishOld!: (value: { ok: false; failure: { code: 'VALIDATION_ERROR'; message: string } }) => void;
		const oldResult = new Promise<{ ok: false; failure: { code: 'VALIDATION_ERROR'; message: string } }>((resolve) => {
			finishOld = resolve;
		});
		const freshResult = { ok: false as const, failure: { code: 'VALIDATION_ERROR' as const, message: 'fresh-result' } };
		const analyze = vi.fn()
			.mockImplementationOnce(async () => await oldResult)
			.mockImplementationOnce(async () => freshResult);
		const resolveTarget = vi.fn(async () => ({ ok: true as const, value: input().target }));
		const scheduler = analysis.create({ resolveTarget, analyze });

		const first = scheduler.analyze(input());
		await vi.waitFor(() => expect(analyze).toHaveBeenCalledTimes(1));
		expect(durable?.claimToken).toBe('claim-1');
		const firstPeer = scheduler.analyze(input());
		await vi.waitFor(() => expect(admitAnalysis).toHaveBeenCalledTimes(2));

		await scheduler.cancelTab(7);
		const canceled = await first;
		expect(canceled).toMatchObject({ ok: false, failure: { code: 'VALIDATION_ERROR' } });
		await expect(firstPeer).resolves.toBe(canceled);

		const second = scheduler.analyze(input());
		await vi.waitFor(() => expect(durable?.state).toBe('queued'));
		const secondPeer = scheduler.analyze(input());
		await vi.waitFor(() => expect(admitAnalysis).toHaveBeenCalledTimes(4));

		finishOld({ ok: false, failure: { code: 'VALIDATION_ERROR', message: 'stale-result' } });
		await settle();

		await expect(Promise.all([second, secondPeer])).resolves.toEqual([freshResult, freshResult]);
		expect(analyze).toHaveBeenCalledTimes(2);
		expect(removeClaim).toHaveBeenNthCalledWith(1, expect.any(String), 'claim-1');
		expect(removeClaim).toHaveBeenNthCalledWith(2, expect.any(String), 'claim-2');
	});
});
