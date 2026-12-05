import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as contract from '@kaiju-ind/schema/contract';
import { contracts, envelope, meterContract, sessionPolicy, sessionReference } from './contract.ts';
import { compose, define } from './meter/mod.ts';
import { meters } from './meter/standard.ts';
import { PolicySchema } from '../resource/session/schema.ts';

const read = (definition: unknown, value: unknown) =>
	(definition as { '~standard': { validate(v: unknown): unknown } })['~standard'].validate(value);

describe('capability contracts', () => {
	it('pass their fixtures, including the derived newer-writer cases', async () => {
		for (const item of contracts()) expect(await contract.verify(item), item.id).toEqual([]);
	});

	it('export under the portable profile', () => {
		for (const item of contracts()) expect(item.describe().problems, item.id).toEqual([]);
	});

	it('cover the envelope, every standard meter and the session', () => {
		const ids = contracts().map((item) => item.id);
		expect(ids).toContain('effect.envelope');
		for (const meter of compose(meters)) expect(ids).toContain(`meter:${meter.id}`);
		expect(ids).toEqual(expect.arrayContaining(['session.reference', 'session.policy']));
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('carry meter facts as meta for generators', () => {
		const [cpu] = compose(meters);
		expect(meterContract(cpu!).describe().meta).toMatchObject({ id: cpu!.id, value: 'integer' });
	});

	it('export decimal and declared-attribute meters', async () => {
		const price = define({
			id: 'test.price',
			value: 'decimal',
			scale: 2,
			attributes: { region: { type: 'string', required: true } },
		});
		const item = meterContract(price);
		expect(await contract.verify(item)).toEqual([]);
		expect(item.describe().rules.map((use) => use.rule)).toEqual(
			expect.arrayContaining(['decimal-string', 'rfc3339-instant']),
		);
		expect(await read(item.definition, { value: '1.255', at: '2026-01-02T03:04:05Z' }))
			.toMatchObject({ issues: expect.any(Array) });
		expect(await read(item.definition, { value: '1.25', at: '2026-01-02T03:04:05Z', attributes: {} }))
			.toMatchObject({ issues: expect.any(Array) });
	});

	it('keep unknown fields in the envelope and the session contracts', async () => {
		expect(await read(envelope.definition, { id: 'a', key: 'k', value: 1, later: true }))
			.toEqual({ value: { id: 'a', key: 'k', value: 1, later: true } });
		expect(sessionPolicy.describe().read).toBe('preserve');
		expect(sessionReference.describe().read).toBe('preserve');
		expect(await read(PolicySchema, { leaseMs: 60, idleMs: 60, borrowMs: 60 }))
			.toEqual({ value: { leaseMs: 60, idleMs: 60, borrowMs: 60, maximumBorrows: 1 } });
		expect(await read(PolicySchema, { leaseMs: 60, idleMs: 60, borrowMs: 60, later: 1 }))
			.toEqual({ value: { leaseMs: 60, idleMs: 60, borrowMs: 60, maximumBorrows: 1, later: 1 } });
	});
});
