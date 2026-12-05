/** Session records stay readable when a newer writer adds fields. @module */
import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import { ClaimSchema, PolicySchema, RecordSchema, ReferenceSchema } from './schema.ts';

const reference = { id: 's1', resource: 'browser', owner: { id: 'executor-1', generation: 1 }, incarnation: 'i1' };
const policy = { leaseMs: 60000, idleMs: 30000, borrowMs: 10000 };

describe('session schemas', () => {
	it('keep unknown fields at every level of a reference', () => {
		const newer = {
			...reference,
			region: 'eu',
			owner: { ...reference.owner, zone: 'a' },
			host: { pool: 'p', id: 'h', rack: 3 },
		};
		expect(ReferenceSchema.parse(newer)).toEqual(newer);
	});

	it('keep unknown fields and still apply the policy default', () => {
		expect(PolicySchema.parse({ ...policy, warmMs: 500 })).toEqual({ ...policy, maximumBorrows: 1, warmMs: 500 });
	});

	it('round-trip a stored record with unknown fields unchanged', () => {
		const record = {
			reference: { ...reference, region: 'eu' },
			policy: { ...policy, maximumBorrows: 2, warmMs: 500 },
			state: 'open',
			expires: 10,
			idleExpires: 20,
			updated: 5,
			claims: [{ id: 'c1', expires: 9, reason: 'scrape' }],
			revision: 7,
		};
		const once = RecordSchema.parse(record);
		expect(once).toEqual(record);
		expect(RecordSchema.parse(JSON.parse(JSON.stringify(once)))).toEqual(record);
		expect(ClaimSchema.parse({ reference, id: 'c1', note: 'x' })).toEqual({ reference, id: 'c1', note: 'x' });
	});

	it('still reject a bad known field', () => {
		expect(() => ReferenceSchema.parse({ ...reference, id: '', later: true })).toThrow();
		expect(() => PolicySchema.parse({ ...policy, maximumBorrows: 0, later: true })).toThrow();
		expect(() =>
			RecordSchema.parse({ reference, policy, state: 'gone', expires: 1, idleExpires: 1, updated: 1, claims: [] })
		)
			.toThrow();
	});
});
