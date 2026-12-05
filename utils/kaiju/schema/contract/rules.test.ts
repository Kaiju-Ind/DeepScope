import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as schema from '../mod.ts';
import * as contract from './mod.ts';

const portable = { target: 'draft-2020-12', libraryOptions: { portable: true } } as const;

describe('named rules', () => {
	it('keeps an RFC 3339 instant as written and rejects impossible calendar days', () => {
		const Instant = contract.instant();
		for (
			const text of ['2026-11-30T12:00:00Z', '2024-02-29T23:59:59.123456789012+05:30', '2000-02-29T00:00:00-00:00']
		) {
			expect(Instant.parse(text)).toBe(text);
		}
		for (
			const text of ['2026-02-29T00:00:00Z', '1900-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-13-01T00:00:00Z']
		) {
			expect(() => Instant.parse(text)).toThrow(schema.SchemaValidationError);
		}
		for (const text of ['2026-11-30T12:00Z', '2026-11-30T12:00:00', '2026-11-30T24:00:00Z', '2026-11-30T12:00:60Z']) {
			expect(contract.isInstant(text)).toBe(false);
		}
	});

	it('limits decimal fraction digits and sign', () => {
		expect(contract.decimal({ scale: 2 }).parse('-12.50')).toBe('-12.50');
		expect(() => contract.decimal({ scale: 2 }).parse('1.234')).toThrow();
		expect(() => contract.decimal({ signed: false }).parse('-1')).toThrow();
		expect(() => contract.decimal({ scale: 0 }).parse('1.0')).toThrow();
		expect(() => contract.decimal().parse('01')).toThrow();
		expect(() => contract.decimal({ scale: -1 })).toThrow(TypeError);
	});

	it('counts length in code points or UTF-16 units as declared', () => {
		const face = '\u{1F600}';
		expect(contract.text({ maxLength: 1 }).parse(face)).toBe(face);
		expect(() => contract.text({ maxLength: 1, unit: 'utf16' }).parse(face)).toThrow();
		expect(contract.text({ minLength: 2, unit: 'utf16' }).parse(face)).toBe(face);
		expect(() => contract.text({ minLength: 2, maxLength: 1 })).toThrow(RangeError);
	});

	it('reads any string through an open enum, so newer values are kept', () => {
		const Access = contract.open(['http', 'browser']);
		expect(Access.parse('browser')).toBe('browser');
		expect(Access.parse('pdf')).toBe('pdf');
		expect(() => Access.parse(1)).toThrow();
		expect(() => contract.open([''] as unknown as ['a'])).toThrow(TypeError);
	});

	it('admits only JSON through the json rule', () => {
		expect(contract.json().parse({ a: [1, 'x', null] })).toEqual({ a: [1, 'x', null] });
		expect(() => contract.json().parse({ f: () => 1 })).toThrow();
		expect(() => contract.json({ maximumDepth: 1 }).parse({ a: { b: 1 } })).toThrow();
	});

	it('marks rules only in portable projections', () => {
		const Instant = contract.instant();
		expect(schema.jsonSchema(Instant, 'output')).not.toHaveProperty('x-kaiju-rule');
		expect(schema.jsonSchema(Instant, 'output', portable)).toMatchObject({
			type: 'string',
			format: 'date-time',
			'x-kaiju-rule': 'rfc3339-instant',
		});
		expect(schema.jsonSchema(contract.open(['a', 'b']), 'output', portable)).toMatchObject({
			'x-kaiju-rule': 'open',
			'x-kaiju-known': ['a', 'b'],
		});
		expect(schema.jsonSchema(contract.json({ maximumDepth: 4 }), 'output', portable)).toEqual({
			'x-kaiju-rule': 'json',
			'x-kaiju-json': { maximumDepth: 4 },
		});
		expect(schema.jsonSchema(schema.number({ integer: true }), 'output', portable)).toMatchObject({
			'x-kaiju-rule': 'safe-integer',
			type: 'integer',
		});
		expect(schema.jsonSchema(schema.string({ maxLength: 3 }), 'output', portable)).toMatchObject({
			'x-kaiju-length': 'codepoint',
		});
		expect(contract.names).toContain('rfc3339-instant');
	});
});

describe('defaults and named()', () => {
	it('copies a constant default for every use and projects it', () => {
		const Tags = schema.defaults(schema.array(schema.string()), ['a']);
		const first = Tags.parse(undefined);
		first.push('b');
		expect(Tags.parse(undefined)).toEqual(['a']);
		expect(schema.jsonSchema(Tags, 'input')).toMatchObject({ type: 'array', default: ['a'] });
		expect(() => schema.defaults(schema.unknown(), (() => undefined) as never).parse(undefined)).not.toThrow();
		expect(() => schema.defaults(schema.unknown(), undefined as never)).toThrow(TypeError);
	});

	it('keeps a function default working and marks it unsupported only for portable export', () => {
		const Borrows = schema.defaults(schema.number({ integer: true, minimum: 1 }), () => 1);
		expect(Borrows.parse(undefined)).toBe(1);
		expect(schema.jsonSchema(Borrows, 'input')).not.toHaveProperty('default');
		expect(schema.jsonSchema(Borrows, 'input', portable)).toMatchObject({ 'x-kaiju-unsupported': 'default' });
	});

	it('runs a named predicate and keeps the old refine error outside portable export', () => {
		const Even = schema.named(schema.number({ integer: true }), 'even', (value) => value % 2 === 0, 'Expected even.');
		expect(Even.parse(2)).toBe(2);
		expect(() => Even.parse(3)).toThrow('Expected even.');
		expect(schema.jsonSchema(Even, 'output')).toEqual(schema.jsonSchema(schema.number({ integer: true }), 'output'));
		expect(() => schema.named(schema.string(), 'Bad Name', () => true, '')).toThrow(TypeError);
		const Refined = schema.refine(schema.string(), (value) => value !== '', 'Required.');
		expect(() => schema.jsonSchema(Refined, 'output')).toThrow('cannot be represented faithfully');
		expect(schema.jsonSchema(Refined, 'output', portable)).toEqual({ 'x-kaiju-unsupported': 'refine' });
	});
});
