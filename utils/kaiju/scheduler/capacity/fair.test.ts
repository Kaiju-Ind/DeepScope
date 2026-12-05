/** Fair admission serves tenants by dominant share, skips heads that do not fit, and reserves after waiting. @module */
import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as capacity from './mod.ts';

/** A clock the test moves by hand. */
function clock() {
	let now = 0;
	return { now: () => now, advance: (ms: number) => void (now += ms) };
}

describe('fair admission', () => {
	it('leases at once when nobody waits, like a FIFO pool', async () => {
		const pool = capacity.fair.create({ browsers: 2 });
		const lease = await capacity.fair.acquire(pool, { browsers: 2 }, { tenant: 'a' });
		expect(capacity.fair.snapshot(pool).available).toEqual({ browsers: 0 });
		lease.release();
		lease.release();
		expect(capacity.fair.snapshot(pool).available).toEqual({ browsers: 2 });
	});

	it("serves another tenant past a head that does not fit, so one tenant's large request blocks only itself", async () => {
		const time = clock();
		const pool = capacity.fair.create({ browsers: 4 }, { now: time.now });
		const held = [
			await capacity.fair.acquire(pool, { browsers: 2 }, { tenant: 'a' }),
			await capacity.fair.acquire(pool, { browsers: 1 }, { tenant: 'b' }),
		];
		const large = capacity.fair.acquire(pool, { browsers: 4 }, { tenant: 'a' });
		const small = capacity.fair.acquire(pool, { browsers: 1 }, { tenant: 'b' });
		// One unit is free: b's request fits and is served though a's larger request arrived first.
		const served = await small;
		expect(capacity.fair.snapshot(pool).queuedRequests).toBe(1);
		for (const lease of [...held, served]) lease.release();
		(await large).release();
	});

	it('alternates two waiting tenants by dominant share, and a heavier weight gets more turns', async () => {
		const pool = capacity.fair.create({ slots: 1 });
		capacity.fair.weight(pool, 'heavy', 3);
		const order: string[] = [];
		const first = await capacity.fair.acquire(pool, { slots: 1 }, { tenant: 'warm' });
		const waits = [];
		for (let index = 0; index < 8; index++) {
			for (const tenant of ['light', 'heavy']) {
				waits.push(
					capacity.fair.acquire(pool, { slots: 1 }, { tenant }).then((lease) => {
						order.push(tenant);
						queueMicrotask(() => lease.release());
					}),
				);
			}
		}
		first.release();
		await Promise.all(waits);
		// In the first 8 turns, weight 3 gets about 3 of every 4 turns while both wait.
		const early = order.slice(0, 8);
		expect(early.filter((tenant) => tenant === 'heavy').length).toBeGreaterThanOrEqual(5);
		expect(early).toContain('light');
	});

	it('charges the dominant share, so a tenant of large requests gets fewer turns', async () => {
		const pool = capacity.fair.create({ browsers: 4, uploads: 40 });
		await (await capacity.fair.acquire(pool, { browsers: 2 }, { tenant: 'big' })).release();
		await (await capacity.fair.acquire(pool, { uploads: 1 }, { tenant: 'small' })).release();
		const tenants = capacity.fair.snapshot(pool).tenants;
		// 2 of 4 browsers is half the pool (500 of 1,000); 1 of 40 uploads is 25. Both start at virtual time 0.
		expect(tenants.find((item) => item.tenant === 'big')!.pass).toBe(500);
		expect(tenants.find((item) => item.tenant === 'small')!.pass).toBe(25);
	});

	it('reserves the pool for a request that waited reserveAfterMs, then serves younger requests again', async () => {
		const time = clock();
		const pool = capacity.fair.create({ browsers: 2 }, { now: time.now, reserveAfterMs: 1000 });
		const a = await capacity.fair.acquire(pool, { browsers: 1 }, { tenant: 'b' });
		const b = await capacity.fair.acquire(pool, { browsers: 1 }, { tenant: 'b' });
		const large = capacity.fair.acquire(pool, { browsers: 2 }, { tenant: 'a' });
		let largeServed = false;
		large.then(() => void (largeServed = true));
		// Before the reservation, a freed unit goes to b's small request.
		const small = capacity.fair.acquire(pool, { browsers: 1 }, { tenant: 'b' });
		a.release();
		const c = await small;
		expect(capacity.fair.snapshot(pool).reservedFor).toBeUndefined();
		time.advance(1000);
		expect(capacity.fair.snapshot(pool).reservedFor).toBe('a');
		// Reserved: b's next request waits though a unit is free, and the freed units collect for a.
		const younger = capacity.fair.acquire(pool, { browsers: 1 }, { tenant: 'b' });
		b.release();
		await Promise.resolve();
		expect(capacity.fair.snapshot(pool).available).toEqual({ browsers: 1 });
		c.release();
		const lease = await large;
		expect(largeServed).toBe(true);
		lease.release();
		(await younger).release();
		expect(capacity.fair.snapshot(pool)).toMatchObject({ queuedRequests: 0, available: { browsers: 2 } });
	});

	it('does not let a tenant that idled spend saved turns in a burst', async () => {
		const pool = capacity.fair.create({ slots: 1 });
		for (let index = 0; index < 10; index++) {
			(await capacity.fair.acquire(pool, { slots: 1 }, { tenant: 'busy' })).release();
		}
		(await capacity.fair.acquire(pool, { slots: 1 }, { tenant: 'late' })).release();
		const tenants = capacity.fair.snapshot(pool).tenants;
		const busy = tenants.find((item) => item.tenant === 'busy')!.pass;
		const late = tenants.find((item) => item.tenant === 'late')!.pass;
		// The late tenant starts at the pool's virtual time, not at 0.
		expect(late).toBeGreaterThanOrEqual(busy);
	});

	it('cancels a waiter without reserving, bounds waiters, and refuses bad input', async () => {
		const pool = capacity.fair.create({ slots: 1 }, { maximumPending: 1 });
		const held = await capacity.fair.acquire(pool, { slots: 1 }, { tenant: 'a' });
		const stop = new AbortController();
		const waiting = capacity.fair.acquire(pool, { slots: 1 }, { tenant: 'b' }, stop.signal);
		await expect(capacity.fair.acquire(pool, { slots: 1 }, { tenant: 'c' })).rejects.toBeInstanceOf(
			capacity.AdmissionWaitLimitError,
		);
		stop.abort('stopped');
		await expect(waiting).rejects.toBe('stopped');
		held.release();
		expect(capacity.fair.snapshot(pool)).toMatchObject({ queuedRequests: 0, available: { slots: 1 } });
		await expect(capacity.fair.acquire(pool, { slots: 2 }, { tenant: 'a' })).rejects.toBeInstanceOf(RangeError);
		await expect(capacity.fair.acquire(pool, { gpus: 1 }, { tenant: 'a' })).rejects.toBeInstanceOf(RangeError);
		await expect(capacity.fair.acquire(pool, { slots: 1 }, { tenant: '' })).rejects.toBeInstanceOf(RangeError);
		expect(() => capacity.fair.weight(pool, 'a', 0)).toThrow(RangeError);
		expect(() => capacity.fair.create({ slots: 1 }, { reserveAfterMs: -1 })).toThrow(RangeError);
	});
});
