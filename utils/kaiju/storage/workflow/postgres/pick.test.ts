import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as pick from './pick.ts';

/** A pick state with the given backlogged leaves. */
function state(...leaves: string[]): pick.StateType {
	return {
		backlog: leaves.map((leaf) => ({ leaf, ready: Infinity })),
		saved: new Map(),
		running: new Map(),
		missed: new Set(),
		sweep: { every: 16, ageMs: 60_000 },
	};
}

describe('pick cache', () => {
	it('returns a put state once, so two claims never share it', () => {
		const cache = new pick.Cache(1_000);
		const one = state('a');
		cache.put('k', one, performance.now());
		expect(cache.take('k')?.state).toBe(one);
		expect(cache.take('k')).toBeUndefined();
	});

	it('returns nothing for a state older than its age, or with no leaves left', () => {
		const cache = new pick.Cache(1_000);
		cache.put('old', state('a'), performance.now() - 5_000);
		expect(cache.take('old')).toBeUndefined();
		cache.put('dry', state(), performance.now());
		expect(cache.take('dry')).toBeUndefined();
	});

	it('keeps the newer of two states and clears the misses of the one it keeps', () => {
		const cache = new pick.Cache(1_000);
		const now = performance.now();
		const newer = state('b');
		newer.missed.add('b');
		cache.put('k', newer, now);
		cache.put('k', state('a'), now - 10);
		const taken = cache.take('k')!;
		expect(taken.state).toBe(newer);
		expect(taken.state.missed.size).toBe(0);
	});

	it('stores nothing when its age is 0', () => {
		const cache = new pick.Cache(0);
		cache.put('k', state('a'), performance.now());
		expect(cache.take('k')).toBeUndefined();
	});

	it('refuses an age outside 0 to 60,000 ms', () => {
		expect(() => new pick.Cache(-1)).toThrow(RangeError);
		expect(() => new pick.Cache(60_001)).toThrow(RangeError);
		expect(() => new pick.Cache(0.5)).toThrow(RangeError);
	});

	it('keys eligible sets by content', () => {
		const a = pick.key({ definitions: [{ id: 'w' }], lineage: [], affinity: null });
		expect(pick.key({ definitions: [{ id: 'w' }], lineage: [], affinity: null })).toBe(a);
		expect(pick.key({ definitions: [{ id: 'w' }], lineage: [], affinity: null, finalizer: true })).not.toBe(a);
	});
});
