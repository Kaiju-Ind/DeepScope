import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as context from '@kaiju-ind/context';
import * as effect from '@kaiju-ind/capability/effect';
import * as standard from './standard.ts';

async function scope() {
	const owner = context.create({ id: 'usage' });
	const seen: { id: string; value: unknown; key: string }[] = [];
	const ctx = effect.scope(owner, {
		effects: standard.effects(),
		emitter: {
			async emit(_ctx, occurrence) {
				seen.push({
					id: occurrence.definition.id,
					value: (occurrence.value as { value: unknown }).value,
					key: occurrence.key,
				});
			},
		},
	});
	return { owner, ctx, seen };
}

describe('standard usage meters', () => {
	it('records one exact reading per available counter and skips unavailable ones', async () => {
		const { owner, ctx, seen } = await scope();
		await using _owner = owner;
		await standard.record(ctx, {
			wallNs: 2_000_000n,
			cpu: { userNs: 18_446_744_073_709_551_615n, systemNs: 500n, throttledNs: 'unavailable' },
			memory: { peakBytes: 64n * 1024n * 1024n },
			io: { readBytes: 'unavailable', writeBytes: 0n },
			net: { rxBytes: 10n, txBytes: 'unavailable' },
		}, { key: 'attempt-1', attributes: { lane: 'chromium' } });
		expect(seen.map((entry) => entry.id)).toEqual([
			'meter:usage.cpu.user',
			'meter:usage.cpu.system',
			'meter:usage.memory.peak',
			'meter:usage.io.write',
			'meter:usage.net.rx',
			'meter:usage.wall',
		]);
		expect(seen[0]!.value).toBe('18446744073709551615');
		expect(seen[0]!.key).toBe('attempt-1:usage.cpu.user');
	});
	it('records queue wait as a histogram reading', async () => {
		const { owner, ctx, seen } = await scope();
		await using _owner = owner;
		await standard.wait(ctx, 1_500_000n, { key: 'attempt-2' });
		expect(seen).toEqual([{ id: 'meter:usage.queue.wait', value: 1_500_000, key: 'attempt-2:usage.queue.wait' }]);
		expect(standard.meters.queueWait.aggregation).toBe('histogram');
	});
});
