/**
 * Example contracts shared by the TypeScript and Rust tests of portable contracts.
 *
 * `bundle/` holds their committed export. `contract/shared.test.ts` checks that it is current and that TypeScript
 * passes every fixture; the Rust crates generate types from the same files and run the same fixtures.
 *
 * @module
 */
import * as schema from '../../mod.ts';
import * as contract from '../../contract/mod.ts';

const preserve = { unknownKeys: 'preserve' } as const;

/** A session reference: optional fields that must be omitted rather than null, and a constant default. */
export const Reference = contract.define(
	'example.session.reference',
	1,
	schema.object({
		id: contract.text({ minLength: 1, maxLength: 64 }),
		generation: schema.number({ integer: true, minimum: 0 }),
		host: schema.optional(
			schema.object(
				{ name: schema.string({ minLength: 1 }), slot: schema.number({ integer: true, minimum: 0 }) },
				preserve,
			),
		),
		borrows: schema.defaults(schema.number({ integer: true, minimum: 1, maximum: 128 }), 1),
	}, preserve),
	{
		description: 'Where a live resource is and who owns it.',
		fixtures: {
			accept: [
				{
					input: { id: 's1', generation: 0 },
					normalized: { id: 's1', generation: 0, borrows: 1 },
					note: 'default fills borrows',
				},
				{ input: { id: 's2', generation: 3, host: { name: 'h', slot: 1 }, borrows: 4 } },
			],
			reject: [
				{ input: { id: 's1', generation: 0, host: null }, note: 'host may be absent, never null' },
				{ input: { id: '', generation: 0 }, note: 'empty id' },
				{ input: { id: 's1', generation: -1 } },
				{ input: { id: 's1', generation: 0, borrows: 129 } },
				{ input: { id: 's1' }, note: 'generation is required' },
			],
		},
	},
);

/** A reading: rules, an open enum, a nullable field, a JSON value, a list, a map and a number-or-text union. */
export const Reading = contract.define(
	'example.reading',
	1,
	schema.object({
		at: contract.instant(),
		total: contract.decimal({ scale: 3 }),
		access: contract.open(['http', 'browser']),
		note: schema.nullable(schema.string()),
		detail: schema.optional(contract.json({ maximumDepth: 4 })),
		tags: schema.array(schema.string({ maxLength: 8 })),
		counts: schema.record(schema.string(), schema.number({ integer: true, minimum: 0 })),
		value: schema.union([schema.number(), contract.decimal()]),
	}, preserve),
	{
		fixtures: {
			accept: [{
				input: {
					at: '2026-11-30T12:00:00.5+02:00',
					total: '1.250',
					access: 'browser',
					note: null,
					tags: ['a'],
					counts: { pages: 2 },
					value: '12345678901234567890',
				},
			}, {
				input: {
					at: '2026-11-30T12:00:00Z',
					total: '0',
					access: 'http',
					note: 'x',
					detail: { a: [1, null] },
					tags: [],
					counts: {},
					value: 1.5,
				},
			}],
			reject: [
				{
					input: { at: '2026-02-30T00:00:00Z', total: '1', access: 'http', note: null, tags: [], counts: {}, value: 1 },
				},
				{
					input: {
						at: '2026-11-30T12:00:00Z',
						total: '1.2345',
						access: 'http',
						note: null,
						tags: [],
						counts: {},
						value: 1,
					},
				},
				{
					input: {
						at: '2026-11-30T12:00:00Z',
						total: '1',
						access: 'http',
						note: null,
						tags: ['toolongtag'],
						counts: {},
						value: 1,
					},
				},
				{
					input: { at: '2026-11-30T12:00:00Z', total: '1', access: 'http', tags: [], counts: {}, value: 1 },
					note: 'note is required, may be null',
				},
				{
					input: {
						at: '2026-11-30T12:00:00Z',
						total: '1',
						access: 'http',
						note: null,
						tags: [],
						counts: { a: -1 },
						value: 1,
					},
				},
				{
					input: {
						at: '2026-11-30T12:00:00Z',
						total: '1',
						access: 'http',
						note: null,
						detail: { a: { b: { c: { d: [] } } } },
						tags: [],
						counts: {},
						value: 1,
					},
				},
			],
		},
	},
);

/** Every example contract. */
export const contracts = [Reference, Reading] as const;

/** Source recorded in the example bundle. */
export const source = { repository: 'Kaiju-Ind/Utils', package: '@kaiju-ind/schema', version: 'fixture' } as const;
