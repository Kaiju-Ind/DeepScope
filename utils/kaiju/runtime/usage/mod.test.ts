import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import process from 'node:process';
import * as usage from './mod.ts';

const root = new URL('../fixtures/usage', import.meta.url).pathname;

describe('process usage', () => {
	it('reads CPU, memory, storage and network counters from captured /proc files', async () => {
		const reading = await usage.read({ pid: 4242 }, { root });
		expect(reading.scope).toBe('process');
		// 250 and 75 clock ticks at 100 ticks per second.
		expect(reading.cpu.userNs).toBe(2_500_000_000n);
		expect(reading.cpu.systemNs).toBe(750_000_000n);
		expect(reading.memory.rssBytes).toBe(102_400n * 1024n);
		expect(reading.memory.peakBytes).toBe(204_800n * 1024n);
		expect(reading.io.readBytes).toBe(4096n);
		expect(reading.net.rxBytes).toBe(1_048_576n + 1024n);
		expect(reading.net.txBytes).toBe(262_144n + 512n);
	});
	it('reports a process the host cannot read as unavailable, not as zero', async () => {
		const reading = await usage.read({ pid: 999_999 }, { root });
		expect(reading.cpu.userNs).toBe('unavailable');
		expect(reading.memory.peakBytes).toBe('unavailable');
	});
});

describe('cgroup usage', () => {
	it('reads cgroup v2 counters and pressure for the cgroup of this process', async () => {
		const reading = await usage.read({ cgroup: true }, { root });
		expect(reading.scope).toBe('cgroup');
		expect(reading.cpu.userNs).toBe(2_500_000_000n);
		expect(reading.cpu.throttledNs).toBe(120_000_000n);
		expect(reading.memory.peakBytes).toBe(1_073_741_824n);
		expect(reading.io.writeBytes).toBe(2_097_152n);
		expect(reading.pressure?.ioSomeAvg10).toBe(4.25);
	});
	it('reports every counter unavailable on a host without cgroup v2', async () => {
		const reading = await usage.read({ cgroup: true }, { root: `${root}/missing` });
		expect(reading.cpu.userNs).toBe('unavailable');
		expect(reading.pressure).toBeUndefined();
	});
});

describe('usage deltas', () => {
	const base = {
		scope: 'process' as const,
		cpu: { userNs: 100n, systemNs: 50n, throttledNs: 'unavailable' as const },
		memory: { rssBytes: 10n, peakBytes: 20n, currentBytes: 10n },
		io: { readBytes: 0n, writeBytes: 0n },
		net: { rxBytes: 0n, txBytes: 0n, scope: 'namespace' as const },
	};
	it('subtracts counters and keeps the higher memory peak', () => {
		const later = {
			...base,
			at: '2026-11-30T00:00:01.000Z',
			cpu: { ...base.cpu, userNs: 400n },
			memory: { ...base.memory, peakBytes: 90n },
		};
		const change = usage.delta({ ...base, at: '2026-11-30T00:00:00.000Z' }, later);
		expect(change.cpu.userNs).toBe(300n);
		expect(change.wallNs).toBe(1_000_000_000n);
		expect(change.memory.peakBytes).toBe(90n);
	});
	it('marks a counter that went backwards, such as after a restart, unavailable', () => {
		const later = { ...base, at: '2026-11-30T00:00:01.000Z', cpu: { ...base.cpu, userNs: 10n } };
		expect(usage.delta({ ...base, at: '2026-11-30T00:00:00.000Z' }, later).cpu.userNs).toBe('unavailable');
	});
});

describe('measure', { skip: process.platform !== 'linux' }, () => {
	it('returns the value and the CPU used by this process during the call', async () => {
		const { value, usage: used } = await usage.measure(
			async () => {
				let total = 0;
				const end = Date.now() + 120;
				while (Date.now() < end) total += Math.sqrt(total + 1);
				return total > 0;
			},
			undefined,
			{ intervalMs: 20 },
		);
		expect(value).toBe(true);
		expect(used.wallNs > 0n).toBe(true);
		expect(used.memory.peakBytes === 'unavailable' || used.memory.peakBytes > 0n).toBe(true);
	});
});
