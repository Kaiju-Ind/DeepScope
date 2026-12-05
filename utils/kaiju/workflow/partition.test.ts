import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as partition from './partition.ts';

describe('partition', () => {
	it('accepts paths of 1 to 5 segments and returns a frozen copy', () => {
		const path = ['org:acme', 'profile:eng'];
		const checked = partition.check(path);
		expect(checked).toEqual(path);
		expect(Object.isFrozen(checked)).toBe(true);
		expect(partition.check(['a', 'b', 'c', 'd', 'e'])).toHaveLength(5);
	});

	it('rejects paths the store could not save or that would clash with bands', () => {
		for (
			const bad of [
				[],
				['a', 'b', 'c', 'd', 'e', 'f'],
				[''],
				['x'.repeat(129)],
				[`a${partition.separator}b`],
				['band:1'],
			]
		) expect(() => partition.check(bad)).toThrow(partition.PartitionError);
	});

	it('accepts only integer priorities 1 to 5', () => {
		expect(partition.priority(1)).toBe(1);
		expect(partition.priority(5)).toBe(5);
		for (const bad of [0, 6, 2.5, Number.NaN]) expect(() => partition.priority(bad)).toThrow(partition.PartitionError);
	});

	it('encodes a leaf as band, partition and appended segments, and lists every ancestor key', () => {
		const leaf = partition.leaf(2, ['org:a', 'p:x'], ['op:1']);
		expect(partition.decode(leaf)).toEqual(['band:2', 'org:a', 'p:x', 'op:1']);
		expect(partition.prefixes(leaf).map(partition.decode)).toEqual([
			['band:2'],
			['band:2', 'org:a'],
			['band:2', 'org:a', 'p:x'],
			['band:2', 'org:a', 'p:x', 'op:1'],
		]);
		expect(partition.decode('')).toEqual([]);
	});

	it('gives bands their 64:16:4:2:1 weights and other nodes the default weight', () => {
		expect([1, 2, 3, 4, 5].map((band) => partition.weightOf(`band:${band}`))).toEqual([
			64_000,
			16_000,
			4_000,
			2_000,
			1_000,
		]);
		expect(partition.weightOf(partition.leaf(1, ['org:a']))).toBe(partition.defaultWeight);
	});

	it('lets a band take only a bounded weight, so no setting can stop a band completely', () => {
		expect(() => partition.band({ weight: partition.bandFloor })).not.toThrow();
		expect(() => partition.band({ weight: partition.bandCeiling })).not.toThrow();
		for (
			const bad of [
				{ paused: true },
				{ maxActive: 0 },
				{ maxActive: 5 },
				{ rate: { perSecond: 1, burst: 1 } },
				{ weight: partition.bandFloor - 1 },
				{ weight: partition.bandCeiling + 1 },
				{ weight: 1.5 },
			]
		) {
			expect(() => partition.band(bad)).toThrow(partition.PartitionError);
		}
	});
});
