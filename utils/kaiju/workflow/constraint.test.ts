import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as constraint from './constraint.ts';

describe('constraint keys', () => {
	it('sorts, removes duplicates and freezes keys, so hosts lock them in one order', () => {
		const keys = constraint.check(['proxy:a', 'host:example.com', 'proxy:a']);
		expect(keys).toEqual(['host:example.com', 'proxy:a']);
		expect(Object.isFrozen(keys)).toBe(true);
		expect(constraint.check([])).toEqual([]);
	});

	it('rejects keys the store could not save', () => {
		for (const bad of [['a', 'b', 'c', 'd', 'e'], [''], ['x'.repeat(257)], ['a\u001fb'], ['tab\there']]) {
			expect(() => constraint.check(bad)).toThrow(constraint.ConstraintError);
		}
		expect(() => constraint.check('host:x' as never)).toThrow(constraint.ConstraintError);
	});

	it('stores rates as integer milli-starts per second', () => {
		expect(constraint.rate({ perSecond: 2.5, burst: 3 })).toEqual({ milli: 2500, burst: 3 });
		expect(constraint.rate({ perSecond: 0.001, burst: 1 })).toEqual({ milli: 1, burst: 1 });
		for (const bad of [{ perSecond: 0, burst: 1 }, { perSecond: Number.NaN, burst: 1 }, { perSecond: 1, burst: 0 }]) {
			expect(() => constraint.rate(bad)).toThrow(constraint.ConstraintError);
		}
	});

	it('checks a demand against the named keys and defaults each key to one unit', () => {
		const demand = constraint.demand(['host:x', 'proxy:pool'], { 'proxy:pool': 2 });
		expect(demand).toEqual({ 'proxy:pool': 2 });
		expect(Object.isFrozen(demand)).toBe(true);
		expect(constraint.units(demand, 'proxy:pool')).toBe(2);
		expect(constraint.units(demand, 'host:x')).toBe(1);
		expect(constraint.units(undefined, 'host:x')).toBe(1);
		expect(() => constraint.demand(['host:x'], { 'proxy:pool': 1 })).toThrow(constraint.ConstraintError);
		for (const units of [0, 1.5, -1, 1_000_001, Number.NaN]) {
			expect(() => constraint.demand(['k'], { k: units })).toThrow(constraint.ConstraintError);
		}
		expect(() => constraint.demand(['k'], [] as never)).toThrow(constraint.ConstraintError);
	});
});

describe('GCRA', () => {
	it('allows a burst, then one start per interval', () => {
		// 1 start per second, burst 3: three starts at t=0, then the fourth waits.
		let tat: number | null = null;
		const allowed: number[] = [];
		for (const now of [0, 0, 0, 0, 999, 1000, 1500, 2000]) {
			const result = constraint.gcra({ tat, now, milli: 1000, burst: 3 });
			if (result.allowed) {
				tat = result.tat;
				allowed.push(now);
			}
		}
		expect(allowed).toEqual([0, 0, 0, 1000, 2000]);
	});

	it('reports when the next start is allowed', () => {
		const first = constraint.gcra({ tat: null, now: 0, milli: 500, burst: 1 });
		expect(first).toEqual({ allowed: true, tat: 2000 });
		expect(constraint.gcra({ tat: 2000, now: 100, milli: 500, burst: 1 })).toEqual({ allowed: false, retryAt: 2000 });
	});

	it('never starts faster than the rate over a long window, whatever the call pattern', () => {
		for (let trial = 0; trial < 50; trial++) {
			const milli = 1 + Math.floor(Math.random() * 5000);
			const burst = 1 + Math.floor(Math.random() * 5);
			let tat: number | null = null;
			let now = 0;
			let starts = 0;
			for (let step = 0; step < 2000; step++) {
				now += Math.floor(Math.random() * 50);
				const result = constraint.gcra({ tat, now, milli, burst });
				if (result.allowed) {
					tat = result.tat;
					starts++;
				}
			}
			// Starts in [0, now] are at most burst plus now / interval.
			expect(starts).toBeLessThanOrEqual(burst + Math.floor(now * milli / 1_000_000) + 1);
		}
	});
});
