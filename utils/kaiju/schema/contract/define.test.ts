import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as schema from '../mod.ts';
import { DateSchema } from '../time.ts';
import * as contract from './mod.ts';

const preserve = { unknownKeys: 'preserve' } as const;

describe('contract.define()', () => {
	it('exports directions, rules and authored fixtures', () => {
		const Reference = contract.define(
			'example.session.reference',
			1,
			schema.object({
				id: contract.text({ minLength: 1, maxLength: 64 }),
				generation: schema.number({ integer: true, minimum: 0 }),
				host: schema.optional(schema.string()),
				borrows: schema.defaults(schema.number({ integer: true, minimum: 1 }), 1),
			}, preserve),
			{
				fixtures: {
					accept: [{ input: { id: 's1', generation: 0 }, normalized: { id: 's1', generation: 0, borrows: 1 } }],
				},
			},
		);
		const document = Reference.describe();
		expect(document).toMatchObject({
			id: 'example.session.reference',
			version: 1,
			kind: 'data',
			read: 'preserve',
			write: 'exact',
			native: 'supported',
		});
		expect(Object.keys(document.directions).sort()).toEqual(['decodeInput', 'decoded']);
		expect(document.rules.map(({ rule, direction, path }) => `${direction} ${path} ${rule}`)).toEqual([
			'decodeInput /properties/borrows default',
			'decodeInput /properties/borrows safe-integer',
			'decodeInput /properties/generation safe-integer',
			'decodeInput /properties/id length',
			'decoded /properties/borrows default',
			'decoded /properties/borrows safe-integer',
			'decoded /properties/generation safe-integer',
			'decoded /properties/id length',
		]);
		expect(document.fixtures.accept).toHaveLength(1);
		expect(Object.isFrozen(document.directions)).toBe(true);
		expect(Reference.describe()).toBe(document);
	});

	it('lists every non-portable part with its pointer', () => {
		const Bad = contract.define(
			'example.bad',
			1,
			schema.object({
				defaulted: schema.defaults(schema.number(), () => 1),
				checked: schema.refine(schema.string(), (value) => value !== '', 'Required.'),
				any: schema.unknown(),
				when: schema.date(),
				kind: schema.oneOf(['a', 'b']),
				nested: schema.object({ name: schema.string() }),
			}, preserve),
		);
		let error: contract.ContractError | undefined;
		try {
			Bad.describe();
		} catch (caught) {
			error = caught as contract.ContractError;
		}
		expect(error).toBeInstanceOf(contract.ContractError);
		expect(
			error!.problems.filter((problem) => problem.direction === 'decoded').map(({ path, reason }) =>
				`${path} ${reason}`
			),
		).toEqual([
			'/properties/any unknown',
			'/properties/checked refine',
			'/properties/defaulted default',
			'/properties/kind closed-enum',
			'/properties/nested closed-object',
			'/properties/when opaque',
		]);
		expect(error!.message).toContain('schema.defaults(x, 1)');
	});

	it('exports a non-portable contract under the typescript profile, marked unsupported', () => {
		const Local = contract.define('example.local', 1, schema.object({ any: schema.unknown() }, preserve), {
			profile: 'typescript',
		});
		expect(Local.describe()).toMatchObject({ native: 'unsupported', profile: 'typescript' });
		expect(Local.describe().problems).toHaveLength(1);
	});

	it('allows closed objects and enums when readers do not preserve', () => {
		const Strict = contract.define('example.strict', 1, schema.object({ kind: schema.oneOf(['a']) }), {
			read: 'reject',
		});
		expect(Strict.describe().problems).toEqual([]);
	});

	it('keeps the codec directions that differ', () => {
		// A Date has no JSON Schema, so this contract is TypeScript-only; the directions still show the wire forms.
		const Clock = contract.define('example.clock', 1, DateSchema, { profile: 'typescript' });
		const { directions } = Clock.describe();
		expect(Object.keys(directions).sort()).toEqual(['decodeInput', 'decoded', 'encoded']);
		expect(directions.decodeInput).toMatchObject({ type: 'string' });
	});

	it('rejects invalid ids, versions, policies and fixture values', () => {
		const Any = schema.object({}, preserve);
		expect(() => contract.define('Bad Id', 1, Any)).toThrow(TypeError);
		expect(() => contract.define('a.b', 0, Any)).toThrow(TypeError);
		expect(() => contract.define('a.b', 1, Any, { write: 'loose' as 'exact' })).toThrow(TypeError);
		expect(() => contract.define('a.b', 1, Any, { fixtures: { accept: [{ input: () => 1 }] } })).toThrow(TypeError);
		expect(contract.define('meter:usage.cpu.user', 1, Any, { kind: 'meter', meta: { unit: 'ns' } }).describe())
			.toMatchObject({ kind: 'meter', meta: { unit: 'ns' } });
		expect(() => contract.define('a.b', 1, Any, { meta: { f: () => 1 } })).toThrow(TypeError);
	});
});
