/**
 * Declare portable contracts and export them for other languages.
 *
 * `define()` names a schema and states how readers treat fields they do not know. `describe()` exports the
 * contract: the JSON Schema of each direction, the named rules a reader must apply and the authored examples.
 * Under the `portable` profile the export fails when another language could not reproduce a check.
 *
 * ```text
 *  schema (TypeScript) ──define(id, version, schema, options)──► contract
 *                                                                   │ describe()
 *                                                                   ▼
 *        { directions: JSON Schema with x-kaiju-* markers, rules, problems, fixtures, limits }
 *                                                                   │
 *               portable profile: any problem ──► ContractError (lists every problem with its pointer)
 * ```
 *
 * @module
 */
import * as jsonValues from '@kaiju-ind/collection/record/json';
import type { StandardJSONSchemaV1, StandardTypedV1 } from '@standard-schema/spec';
import type { Codec } from '../codec/types.ts';
import { jsonSchema } from '../validation.ts';
import type {
	ContractOptions,
	DefinitionType,
	DirectionName,
	DocumentType,
	FixturesType,
	ProblemType,
	RuleUseType,
} from './types.ts';

/** A contract: a named, versioned schema with an export for other languages. */
export interface ContractType<Definition extends DefinitionType = DefinitionType> {
	/** Contract id. */
	readonly id: string;
	/** Major version. */
	readonly version: number;
	/** The reader or codec that TypeScript uses. */
	readonly definition: Definition;
	/** Options as given, with defaults applied. */
	readonly options: Readonly<Required<Pick<ContractOptions, 'kind' | 'profile' | 'read' | 'write'>>> & ContractOptions;
	/**
	 * Export the contract. The result is computed once and frozen.
	 *
	 * @throws {ContractError} Under the `portable` profile, when any part cannot be reproduced in another language.
	 */
	describe(): DocumentType;
}

/** Thrown when a contract cannot be exported under its profile. */
export class ContractError extends TypeError {
	/** Contract id. */
	readonly contract: string;
	/** Every non-portable part, with its direction and JSON pointer. */
	readonly problems: readonly ProblemType[];

	constructor(contract: string, problems: readonly ProblemType[]) {
		super(
			`${contract} is not portable:\n` +
				problems.map((problem) =>
					`  ${problem.direction}${problem.path || '/'}: ${advice[problem.reason] ?? problem.reason}`
				)
					.join('\n'),
		);
		this.name = 'ContractError';
		this.contract = contract;
		this.problems = problems;
	}
}

/** What to do about each kind of problem. */
const advice: Readonly<Record<string, string>> = {
	default: 'a function default; pass a constant: schema.defaults(x, 1)',
	refine: 'an unnamed refine; use schema.named() or a rule from @kaiju-ind/schema/contract',
	transform: 'a transform; declare a codec with an explicit encoding instead',
	unknown: 'schema.unknown() admits any host value; use contract.json()',
	opaque: 'a reader with no JSON Schema (date, lazy, guard or a foreign callback)',
	'closed-object': "an object that rejects or strips unknown fields; use { unknownKeys: 'preserve' }",
	'closed-enum': 'a closed enum; use contract.open([...]) so newer values are kept',
};

const idPattern = /^[a-z][a-z0-9]*(?:[._:-][a-z0-9]+)*$/u;

/**
 * Declare one contract.
 *
 * @param id Stable id, such as `kaiju.crawl.content.projected`. Lower-case words joined by `.`, `_`, `:` or `-`.
 * @param version Major version, a positive integer. Compatible changes keep it.
 * @param definition A reader from `@kaiju-ind/schema`, or a codec from `@kaiju-ind/schema/codec`.
 * @param options Kind, profile, reader policy, limits, fixtures and deprecated fields.
 * @throws {TypeError} When the id, version, options or a fixture value is invalid. Fixtures must be JSON values.
 *
 * @example
 * ```ts
 * import * as schema from '@kaiju-ind/schema';
 * import * as contract from '@kaiju-ind/schema/contract';
 *
 * const Reference = contract.define('example.session.reference', 1, schema.object({
 *   id: schema.string({ minLength: 1 }),
 *   generation: schema.number({ integer: true, minimum: 0 }),
 * }, { unknownKeys: 'preserve' }), {
 *   fixtures: { accept: [{ input: { id: 's1', generation: 0 } }], reject: [{ input: { id: '' } }] },
 * });
 * console.log(Reference.describe().rules); // [{ rule: 'safe-integer', direction: 'decoded', path: '/properties/generation' }]
 * ```
 */
export function define<const Definition extends DefinitionType>(
	id: string,
	version: number,
	definition: Definition,
	options: ContractOptions = {},
): ContractType<Definition> {
	if (!idPattern.test(id)) throw new TypeError(`Invalid contract id ${JSON.stringify(id)}.`);
	if (!Number.isSafeInteger(version) || version < 1) throw new TypeError(`${id}: version must be a positive integer.`);
	const owned = Object.freeze({
		...options,
		kind: options.kind ?? 'data',
		profile: options.profile ?? 'portable',
		read: options.read ?? 'preserve',
		write: options.write ?? 'exact',
	});
	if (!['data', 'effect', 'meter'].includes(owned.kind)) throw new TypeError(`${id}: invalid kind.`);
	if (!['portable', 'typescript'].includes(owned.profile)) throw new TypeError(`${id}: invalid profile.`);
	if (!['preserve', 'strip', 'reject'].includes(owned.read)) throw new TypeError(`${id}: invalid read policy.`);
	if (owned.write !== 'exact') throw new TypeError(`${id}: the write policy is always exact.`);
	const fixtures = copyFixtures(id, options.fixtures);
	let meta: jsonValues.Value | undefined;
	if (options.meta !== undefined) {
		try {
			meta = deepFreeze(jsonValues.copy(options.meta as jsonValues.Value));
		} catch (error) {
			throw new TypeError(`${id}: meta must be JSON: ${(error as Error).message}`);
		}
	}
	let document: DocumentType | undefined;
	return Object.freeze({
		id,
		version,
		definition,
		options: owned,
		describe(): DocumentType {
			document ??= build(id, version, definition, owned, fixtures, meta);
			return document;
		},
	});
}

/** Copy fixtures as JSON, so the export never borrows caller objects. */
function copyFixtures(id: string, fixtures: FixturesType = {}): Required<FixturesType> {
	try {
		return deepFreeze({
			accept: (fixtures.accept ?? []).map((entry) => jsonValues.copy(entry as unknown as jsonValues.Value)),
			reject: (fixtures.reject ?? []).map((entry) => jsonValues.copy(entry as unknown as jsonValues.Value)),
		}) as unknown as Required<FixturesType>;
	} catch (error) {
		throw new TypeError(`${id}: fixtures must be JSON values: ${(error as Error).message}`);
	}
}

/** The projection options that ask builders for markers instead of exceptions. */
const portableOptions: StandardJSONSchemaV1.Options = Object.freeze({
	target: 'draft-2020-12',
	libraryOptions: Object.freeze({ portable: true }),
});

function isCodec(definition: DefinitionType): definition is Codec {
	return (definition as Codec).kind === 'codec' && typeof (definition as Codec).decode === 'object' &&
		typeof (definition as Codec).encode === 'object';
}

/** Project one direction; a converter that still throws becomes an `opaque` problem at the root. */
function project(definition: StandardTypedV1, io: 'input' | 'output'): Record<string, unknown> {
	try {
		return jsonSchema(definition, io, portableOptions);
	} catch {
		return { 'x-kaiju-unsupported': 'opaque' };
	}
}

function same(left: unknown, right: unknown): boolean {
	return JSON.stringify(left) === JSON.stringify(right);
}

function build(
	id: string,
	version: number,
	definition: DefinitionType,
	options: ContractType['options'],
	fixtures: Required<FixturesType>,
	meta: jsonValues.Value | undefined,
): DocumentType {
	const directions: Partial<Record<DirectionName, Record<string, unknown>>> = {};
	if (isCodec(definition)) {
		const decodeInput = project(definition.decode as StandardTypedV1, 'input');
		const decoded = project(definition.decode as StandardTypedV1, 'output');
		const encodeInput = project(definition.encode as StandardTypedV1, 'input');
		const encoded = project(definition.encode as StandardTypedV1, 'output');
		if (!same(decodeInput, decoded)) directions.decodeInput = decodeInput;
		directions.decoded = decoded;
		if (!same(encodeInput, decoded)) directions.encodeInput = encodeInput;
		directions.encoded = encoded;
	} else {
		const decodeInput = project(definition, 'input');
		const decoded = project(definition, 'output');
		if (!same(decodeInput, decoded)) directions.decodeInput = decodeInput;
		directions.decoded = decoded;
	}
	const rules: RuleUseType[] = [];
	const problems: ProblemType[] = [];
	for (const [direction, root] of Object.entries(directions) as [DirectionName, Record<string, unknown>][]) {
		const reading = direction === 'decodeInput' || direction === 'decoded';
		walk(root, '', (node, path) => {
			const rule = node['x-kaiju-rule'];
			if (typeof rule === 'string') rules.push({ rule, direction, path });
			if (Object.hasOwn(node, 'default')) rules.push({ rule: 'default', direction, path });
			const unsupported = node['x-kaiju-unsupported'];
			if (typeof unsupported === 'string') problems.push({ reason: unsupported, direction, path });
			if (reading && options.read === 'preserve') {
				if (node['type'] === 'object' && node['additionalProperties'] === false) {
					problems.push({ reason: 'closed-object', direction, path });
				}
				if (Array.isArray(node['enum'])) problems.push({ reason: 'closed-enum', direction, path });
			}
		});
	}
	const key = (entry: RuleUseType | ProblemType) =>
		`${entry.direction}\u0000${entry.path}\u0000${'rule' in entry ? entry.rule : entry.reason}`;
	const order = (left: RuleUseType | ProblemType, right: RuleUseType | ProblemType) =>
		key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0;
	rules.sort(order);
	problems.sort(order);
	if (options.profile === 'portable' && problems.length > 0) throw new ContractError(id, problems);
	return deepFreeze({
		id,
		version,
		kind: options.kind,
		profile: options.profile,
		read: options.read,
		write: options.write,
		native: problems.length === 0 ? 'supported' : 'unsupported',
		...(options.description === undefined ? {} : { description: options.description }),
		...(meta === undefined ? {} : { meta }),
		directions,
		rules,
		problems,
		limits: { ...(options.limits ?? {}) },
		fixtures,
		deprecated: [...(options.deprecated ?? [])].map((entry) => ({ ...entry })),
	}) as DocumentType;
}

/** Keywords whose value is one schema. */
const single = [
	'items',
	'additionalProperties',
	'propertyNames',
	'not',
	'if',
	'then',
	'else',
	'contains',
	'unevaluatedItems',
	'unevaluatedProperties',
];
/** Keywords whose value is a list of schemas. */
const lists = ['anyOf', 'oneOf', 'allOf', 'prefixItems'];
/** Keywords whose value maps names to schemas. */
const maps = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'];

/** Visit every schema node, depth first, with its RFC 6901 JSON pointer. Annotation values are never visited. */
function walk(
	node: Record<string, unknown>,
	path: string,
	visit: (node: Record<string, unknown>, path: string) => void,
): void {
	visit(node, path);
	const escape = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');
	const schemaAt = (value: unknown, at: string) => {
		if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
			walk(value as Record<string, unknown>, at, visit);
		}
	};
	for (const key of single) schemaAt(node[key], `${path}/${key}`);
	for (const key of lists) {
		const value = node[key];
		if (Array.isArray(value)) value.forEach((item, index) => schemaAt(item, `${path}/${key}/${index}`));
	}
	for (const key of maps) {
		const value = node[key];
		if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
			for (const [name, child] of Object.entries(value)) schemaAt(child, `${path}/${key}/${escape(name)}`);
		}
	}
}

function deepFreeze<Value>(value: Value): Value {
	if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value)) deepFreeze(child);
	}
	return value;
}
