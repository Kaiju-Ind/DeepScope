/**
 * Portable contracts for the values this package sends to other languages: the effect envelope, one reading per
 * meter, and the session reference and policy.
 *
 * Each contract is a `@kaiju-ind/schema/contract` definition, so it exports as JSON Schema with named rules,
 * fixtures and generator facts. `contracts.ts` writes them as a bundle under `contracts/`, and the Rust crate
 * `kaiju-effect` generates its types from that bundle with `kaiju-contract-gen`. A Rust build never runs Deno.
 *
 * ```text
 *  meter.define({...}) ──► meterContract() ─┐
 *  envelope, session  ──────────────────────┼─► contract.bundle() ─► contracts/** (committed, checked in CI)
 *                                           │                               │
 *                                           │                               ├─► kaiju-contract-gen ─► Rust types
 *                                           │                               └─► fixtures run in TS and Rust
 * ```
 *
 * Readers keep fields they do not know (`preserve`), so a newer writer never breaks an older reader. This holds
 * for every contract here, the session reference and policy included.
 *
 * @module
 */
import * as schema from '@kaiju-ind/schema';
import * as contract from '@kaiju-ind/schema/contract';
import type { AcceptType, ContractType, RejectType } from '@kaiju-ind/schema/contract';
import type { MeterDefinition } from './meter/types.ts';
import { meters } from './meter/standard.ts';
import { compose } from './meter/mod.ts';
import { PolicySchema, ReferenceSchema } from '../resource/session/schema.ts';

const preserve = { unknownKeys: 'preserve' } as const;
const at = '2026-01-02T03:04:05.123Z';

/** The effect envelope that crosses processes: `{ id, key, value }`. The value is any JSON. */
export const envelope: ContractType = contract.define(
	'effect.envelope',
	1,
	schema.object({
		id: schema.string({ minLength: 1 }),
		key: schema.string({ minLength: 1 }),
		value: contract.json(),
	}, preserve),
	{
		kind: 'effect',
		description: 'One effect as it crosses a process boundary.',
		fixtures: {
			accept: [
				{ input: { id: 'meter:usage.cpu.user', key: 'attempt-1:usage.cpu.user', value: { value: 1, at } } },
				{ input: { id: 'mail.sent', key: 'k', value: null }, note: 'null is a JSON value' },
			],
			reject: [
				{ input: { id: '', key: 'k', value: 1 }, note: 'empty id' },
				{ input: { id: 'a', value: 1 }, note: 'missing key' },
			],
		},
	},
);

/** Reading value for one meter kind, with named rules only, so the reading stays portable. */
function value(definition: MeterDefinition): schema.JsonReader<number | string, number | string> {
	switch (definition.value ?? 'number') {
		case 'integer':
			return schema.union([
				schema.number({ integer: true }),
				schema.string({ pattern: /^-?(?:0|[1-9]\d*)$/u }),
			]) as schema.JsonReader<number | string, number | string>;
		case 'decimal':
			return contract.decimal({ ...(definition.scale === undefined ? {} : { scale: definition.scale }) });
		default:
			return schema.union([
				schema.number(),
				schema.string({ pattern: /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u }),
			]) as schema.JsonReader<number | string, number | string>;
	}
}

/** Declared attributes as named fields; undeclared ones are kept. Without a declaration, any scalar map. */
function attributes(definition: MeterDefinition) {
	const declared = Object.entries(definition.attributes ?? {});
	if (declared.length === 0) {
		return schema.optional(
			schema.record(schema.string(), schema.union([schema.string(), schema.number(), schema.boolean()])),
		);
	}
	return schema.optional(schema.object(
		Object.fromEntries(declared.map(([name, spec]) => {
			const field = spec.type === 'string'
				? schema.string()
				: spec.type === 'integer'
				? schema.number({ integer: true })
				: schema.boolean();
			return [name, spec.required === true ? field : schema.optional(field)];
		})),
		preserve,
	));
}

/** Example values of one meter kind, for fixtures. */
function examples(definition: MeterDefinition): { accept: AcceptType[]; reject: RejectType[] } {
	const late = { value: 1, at: '2026-02-30T00:00:00Z' };
	switch (definition.value ?? 'number') {
		case 'integer':
			return {
				accept: [
					{ input: { value: 3, at } },
					{ input: { value: '9007199254740993', at }, note: 'above 2^53 travels as text' },
				],
				reject: [
					{ input: { value: 1.5, at }, note: 'not an integer' },
					{ input: { value: 9007199254740993, at }, note: 'unsafe integer as a number' },
					{ input: late, note: 'February 30' },
				],
			};
		case 'decimal':
			return {
				accept: [{ input: { value: '1.5', at } }],
				reject: [{ input: { value: 1.5, at }, note: 'decimals travel as text' }, { input: late }],
			};
		default:
			return {
				accept: [{ input: { value: 0.25, at } }, { input: { value: '12', at } }],
				reject: [{ input: { value: true, at } }, { input: late, note: 'February 30' }],
			};
	}
}

/**
 * The portable contract of one meter's reading. Its id is the meter's effect id (`meter:<id>`), and `meta` holds the
 * unit, value kind, scale, aggregation and attributes that a generator needs for the meter's constants.
 */
export function meterContract(definition: MeterDefinition, version = 1): ContractType {
	const kind = definition.value ?? 'number';
	return contract.define(
		definition.effect.id,
		version,
		schema.object({ value: value(definition), at: contract.instant(), attributes: attributes(definition) }, preserve),
		{
			kind: 'meter',
			description: definition.description ?? `Reading of ${definition.id}.`,
			meta: {
				id: definition.id,
				value: kind,
				...(definition.unit === undefined ? {} : { unit: definition.unit }),
				...(definition.scale === undefined ? {} : { scale: definition.scale }),
				...(definition.aggregation === undefined ? {} : { aggregation: definition.aggregation }),
				...(definition.attributes === undefined ? {} : { attributes: definition.attributes }),
			},
			fixtures: examples(definition),
		},
	);
}

/** Where a live session is and who owns it. */
export const sessionReference: ContractType = contract.define('session.reference', 1, ReferenceSchema, {
	kind: 'data',
	description: 'Where a live session is and who owns it.',
	fixtures: {
		accept: [
			{
				input: { id: 's1', resource: 'browser', owner: { id: 'executor-1', generation: 1 }, incarnation: 'i1' },
			},
			{
				input: {
					id: 's2',
					resource: 'browser',
					owner: { id: 'executor-1', generation: 2 },
					incarnation: 'i2',
					host: { pool: 'chromium', id: 'h1' },
				},
			},
		],
		reject: [{ input: { id: '', resource: 'browser', owner: { id: 'executor-1', generation: 1 }, incarnation: 'i1' } }],
	},
});

/** Lease, idle and borrow budgets of a session. */
export const sessionPolicy: ContractType = contract.define('session.policy', 1, PolicySchema, {
	kind: 'data',
	description: 'Lease, idle and borrow budgets of a session.',
	fixtures: {
		accept: [
			{
				input: { leaseMs: 60000, idleMs: 30000, borrowMs: 10000 },
				normalized: { leaseMs: 60000, idleMs: 30000, borrowMs: 10000, maximumBorrows: 1 },
				note: 'default fills maximumBorrows',
			},
		],
		reject: [{ input: { leaseMs: 60000, idleMs: 30000, borrowMs: 10000, maximumBorrows: 0 } }],
	},
});

/** Every contract this package exports, in bundle order. */
export function contracts(): readonly ContractType[] {
	return [envelope, ...compose(meters).map((meter) => meterContract(meter)), sessionReference, sessionPolicy];
}
