import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as fair from './mod.ts';

/** A clock the test moves by hand. */
function manual() {
	let now = 0;
	return { clock: () => now, move: (ms: number) => (now += ms) };
}

/** Take `count` single picks and return the first path segment of each. */
function drain(scheduler: fair.FairType<null>, count: number, holder: fair.HolderType = { free: {} }): string[] {
	const seen: string[] = [];
	for (let index = 0; index < count; index++) {
		const [lease] = scheduler.take(holder, 1);
		if (lease === undefined) break;
		seen.push(lease.item.path[0]!);
		scheduler.settle(lease, 10);
	}
	return seen;
}

function fill(
	scheduler: fair.FairType<null>,
	prefix: string,
	path: string[],
	count: number,
	extra: Partial<fair.ItemType<null>> = {},
) {
	for (let index = 0; index < count; index++) {
		scheduler.add({ id: `${prefix}${index}`, path, value: null, ...extra });
	}
}

describe('fair sharing', () => {
	it('serves a tenant with one item right after a tenant with a large backlog', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		fill(scheduler, 'a', ['org:a'], 10_000);
		drain(scheduler, 50);
		scheduler.add({ id: 'b0', path: ['org:b'], value: null });
		expect(drain(scheduler, 2)).toContain('org:b');
	});

	it('keeps one busy profile from starving another profile of the same org', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		fill(scheduler, 'e', ['org:a', 'profile:eng'], 5_000);
		drain(scheduler, 100);
		scheduler.add({ id: 's0', path: ['org:a', 'profile:sales'], value: null });
		const [first, second] = scheduler.take({ free: {} }, 2);
		expect([first!.item.path[1], second!.item.path[1]]).toContain('profile:sales');
	});

	it('divides picks by weight among backlogged siblings', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		scheduler.configure(['org:a'], { weight: 3000 });
		fill(scheduler, 'a', ['org:a'], 5_000);
		fill(scheduler, 'b', ['org:b'], 5_000);
		const seen = drain(scheduler, 4_000);
		const share = seen.filter((segment) => segment === 'org:a').length / seen.length;
		expect(Math.abs(share - 0.75)).toBeLessThan(0.02);
	});

	it('starts an idle tenant at the current virtual time instead of giving it saved credit', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		fill(scheduler, 'a', ['org:a'], 1_000);
		fill(scheduler, 'b', ['org:b'], 1);
		drain(scheduler, 400);
		fill(scheduler, 'c', ['org:b'], 300);
		// org:b was idle for most of the run. It must alternate with org:a, not take a long burst.
		const next = drain(scheduler, 20);
		expect(next.filter((segment) => segment === 'org:b').length).toBeLessThanOrEqual(11);
	});

	it('breaks a tie of passes by the older head item, then by a stable hash, not by key order', () => {
		const time = manual();
		const scheduler = fair.create<null>({ capacity: { slot: 16 }, clock: time.clock });
		scheduler.add({ id: 'z0', path: ['org:z'], value: null });
		time.move(5);
		scheduler.add({ id: 'a0', path: ['org:a'], value: null });
		expect(drain(scheduler, 1)).toEqual(['org:z']);
		const same = fair.create<null>({ capacity: { slot: 16 }, clock: () => 0 });
		same.add({ id: 'a0', path: ['org:a'], value: null });
		same.add({ id: 'z0', path: ['org:z'], value: null });
		const first = ['org:a', 'org:z'].sort((p, q) => fair.hash(`band:3\u001f${p}`) - fair.hash(`band:3\u001f${q}`));
		expect(drain(same, 1)).toEqual([first[0]]);
	});

	it('backs up to the next sibling when every ready child of the entered node is held back', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 }, clock: () => 0 });
		scheduler.configure(['org:a', 'p:x'], { paused: true });
		fill(scheduler, 'x', ['org:a', 'p:x'], 3);
		fill(scheduler, 'b', ['org:b'], 3);
		expect(drain(scheduler, 2)).toEqual(['org:b', 'org:b']);
	});

	it('serves items held directly by a node that also has child nodes', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 }, clock: () => 0 });
		fill(scheduler, 'a', ['org:a'], 50);
		fill(scheduler, 'x', ['org:a', 'p:x'], 50);
		const seen: number[] = [];
		for (let index = 0; index < 20; index++) {
			const [lease] = scheduler.take({ free: {} }, 1);
			seen.push(lease!.item.path.length);
			scheduler.settle(lease!, 10);
		}
		expect(seen.filter((depth) => depth === 1).length).toBe(10);
	});

	it('charges long work more, so a tenant with slow items gets fewer picks', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		fill(scheduler, 'a', ['org:slow'], 2_000);
		fill(scheduler, 'b', ['org:fast'], 2_000);
		const seen: string[] = [];
		for (let index = 0; index < 1_000; index++) {
			const [lease] = scheduler.take({ free: {} }, 1);
			seen.push(lease!.item.path[0]!);
			scheduler.settle(lease!, lease!.item.path[0] === 'org:slow' ? 40 : 10);
		}
		expect(seen.filter((segment) => segment === 'org:fast').length).toBeGreaterThan(600);
	});
});

describe('priority bands', () => {
	it('gives every weighted band a share, so band 5 never starves', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		fill(scheduler, 'h', ['org:a'], 2_000, { band: 1 });
		fill(scheduler, 'l', ['org:b'], 2_000, { band: 5 });
		const seen = drain(scheduler, 650);
		expect(seen.filter((segment) => segment === 'org:b').length).toBeGreaterThanOrEqual(9);
	});

	it('runs strict bands in order and promotes items that waited too long', () => {
		const time = manual();
		const scheduler = fair.create<null>({
			capacity: { slot: 16 },
			bands: 'strict',
			promoteAfterMs: 1_000,
			clock: time.clock,
		});
		fill(scheduler, 'h', ['org:a'], 100, { band: 2 });
		scheduler.add({ id: 'low', path: ['org:b'], band: 3, value: null });
		expect(drain(scheduler, 5)).toEqual(['org:a', 'org:a', 'org:a', 'org:a', 'org:a']);
		// Every waiting item moves up one band per period, at most to band 1. After two periods "low" shares
		// band 1 with org:a's items and is served by fair sharing.
		time.move(1_000);
		scheduler.take({ free: {} }, 0);
		time.move(1_000);
		expect(drain(scheduler, 2)).toContain('org:b');
	});
});

describe('limits', () => {
	it('holds a node at its maxActive until a lease settles', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		scheduler.configure(['org:a'], { maxActive: 1 });
		fill(scheduler, 'a', ['org:a'], 5);
		const [first] = scheduler.take({ free: {} }, 3);
		expect(scheduler.take({ free: {} }, 3)).toHaveLength(0);
		expect(scheduler.explain('a1')).toMatchObject({ state: 'queued', blocked: 'concurrency' });
		scheduler.settle(first!, 5);
		expect(scheduler.take({ free: {} }, 3)).toHaveLength(1);
	});

	it('limits starts by rate with a burst', () => {
		const time = manual();
		const scheduler = fair.create<null>({ capacity: { slot: 16 }, clock: time.clock });
		scheduler.configure(['org:a'], { rate: { perSecond: 2, burst: 2 } });
		fill(scheduler, 'a', ['org:a'], 10);
		expect(scheduler.take({ free: {} }, 10)).toHaveLength(2);
		time.move(500);
		expect(scheduler.take({ free: {} }, 10)).toHaveLength(1);
	});

	it('shares a constraint key such as one target host across tenants', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		scheduler.configureConstraint('host:example.com', { maxActive: 1 });
		fill(scheduler, 'a', ['org:a'], 3, { constraints: ['host:example.com'] });
		fill(scheduler, 'b', ['org:b'], 3, { constraints: ['host:example.com'] });
		fill(scheduler, 'c', ['org:c'], 3);
		const leases = scheduler.take({ free: {} }, 10);
		const constrained = leases.filter((lease) => lease.item.constraints !== undefined);
		expect(constrained).toHaveLength(1);
		expect(leases.filter((lease) => lease.item.path[0] === 'org:c')).toHaveLength(3);
	});

	it('takes only items whose demand fits the free units', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16, tab: 12 } });
		scheduler.add({ id: 'big', path: ['org:a'], demand: { slot: 1, tab: 4 }, value: null });
		scheduler.add({ id: 'small', path: ['org:b'], demand: { slot: 1, tab: 1 }, value: null });
		const leases = scheduler.take({ free: { tab: 2 } }, 5);
		expect(leases.map((lease) => lease.item.id)).toEqual(['small']);
	});

	it('serves only the lanes a holder has, without stalling other tenants', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		fill(scheduler, 'x', ['org:a'], 5, { lane: 'camoufox' });
		fill(scheduler, 'y', ['org:b'], 5, { lane: 'chromium' });
		const leases = scheduler.take({ lanes: ['chromium'], free: {} }, 10);
		expect(leases.every((lease) => lease.item.lane === 'chromium')).toBe(true);
		expect(leases).toHaveLength(5);
	});

	it('takes work that already started before new work at the same path', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		scheduler.add({ id: 'new', path: ['org:a'], value: null });
		scheduler.add({ id: 'next', path: ['org:a'], class: 'continue', value: null });
		expect(scheduler.take({ free: {} }, 1)[0]!.item.id).toBe('next');
	});
});

describe('inspection and input', () => {
	it('reports passes, counts and block reasons in a snapshot', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 16 } });
		scheduler.configure(['org:a'], { paused: true });
		fill(scheduler, 'a', ['org:a', 'profile:eng'], 2);
		const [band] = scheduler.snapshot().nodes;
		expect(band!.path).toEqual(['band:3']);
		expect(band!.children[0]).toMatchObject({ path: ['band:3', 'org:a'], queued: 2, blocked: 'paused' });
		expect(scheduler.explain('missing')).toEqual({ state: 'unknown' });
	});

	it('rejects invalid paths and duplicate ids', () => {
		const scheduler = fair.create<null>({ capacity: { slot: 1 } });
		expect(() => scheduler.add({ id: 'x', path: [], value: null })).toThrow(fair.FairPathError);
		expect(() => scheduler.add({ id: 'x', path: ['a'.repeat(129)], value: null })).toThrow(fair.FairPathError);
		scheduler.add({ id: 'x', path: ['org:a'], value: null });
		expect(() => scheduler.add({ id: 'x', path: ['org:a'], value: null })).toThrow(fair.FairPathError);
		expect(scheduler.remove('x')).toBe(true);
		expect(scheduler.size).toEqual({ queued: 0, leased: 0 });
	});
});
