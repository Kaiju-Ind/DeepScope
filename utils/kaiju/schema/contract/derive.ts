/**
 * Derive "newer writer" fixtures from accepted ones.
 *
 * The owner's rule for wire and stored data: a writer that adds a field or an enum value must not break an older
 * reader. This module turns the rule into test data. For every accepted fixture of a `preserve` contract it makes
 * one more case in which a newer writer:
 *
 * - adds the field `kaijuNewer` (holding a nested object) to every object the schema describes, and
 * - writes `kaiju-newer-value` wherever the schema has an open enum (`contract.open()`).
 *
 * The expected result applies the same changes to the normalized value. Every reader, in every language, must
 * return it: the unknown field kept as written, the unknown enum value kept as text.
 *
 * ```text
 *  accept { input: { access: 'http', at } }
 *      ──derive──► accept { input: { access: 'kaiju-newer-value', at, kaijuNewer: { added: true } },
 *                           normalized: same changes on the normalized value }
 * ```
 *
 * @module
 */
import type { AcceptType, DocumentType } from './types.ts';

/** Name of the field a newer writer adds. */
export const field = 'kaijuNewer';
/** Value a newer writer puts in that field: a nested object, so nested unknown data is kept too. */
export const added: Readonly<Record<string, unknown>> = Object.freeze({ added: true });
/** Enum value a newer writer uses. */
export const value = 'kaiju-newer-value';

type Node = Record<string, unknown>;

/** Apply the newer-writer changes to one value, following the schema. Returns a fresh value. */
export function newer(schema: Node, input: unknown): unknown {
	if (schema['x-kaiju-rule'] === 'open' && typeof input === 'string') return value;
	if (Array.isArray(input)) {
		const items = schema['items'];
		return input.map((item) => item !== null && typeof items === 'object' ? newer(items as Node, item) : item);
	}
	for (const key of ['anyOf', 'oneOf'] as const) {
		const choices = schema[key];
		if (Array.isArray(choices)) {
			// Use the first choice whose type fits; nullable values are `anyOf: [T, { type: 'null' }]`.
			const choice = (choices as Node[]).find((option) => fits(option, input));
			return choice === undefined ? input : newer(choice, input);
		}
	}
	if (input === null || typeof input !== 'object') return input;
	const properties = schema['properties'];
	if (schema['type'] !== 'object' || properties === null || typeof properties !== 'object') return input;
	const output: Record<string, unknown> = {};
	for (const [key, child] of Object.entries(input as Record<string, unknown>)) {
		const declared = (properties as Record<string, Node>)[key];
		output[key] = declared === undefined ? child : newer(declared, child);
	}
	output[field] = structuredClone(added);
	return output;
}

function fits(schema: Node, input: unknown): boolean {
	const type = schema['type'];
	if (type === 'null') return input === null;
	if (type === 'object') return input !== null && typeof input === 'object' && !Array.isArray(input);
	if (type === 'array') return Array.isArray(input);
	if (type === 'string') return typeof input === 'string';
	if (type === 'integer' || type === 'number') return typeof input === 'number';
	if (type === 'boolean') return typeof input === 'boolean';
	return input !== null;
}

/**
 * The derived fixtures of one exported contract. Empty unless readers preserve unknown fields.
 *
 * Each derived case keeps its source fixture's `encoded` value unset: a writer emits exactly the declared fields,
 * plus the unknown ones it read and carries on.
 */
export function derive(document: Pick<DocumentType, 'read' | 'directions' | 'fixtures'>): readonly AcceptType[] {
	if (document.read !== 'preserve') return [];
	const reading = (document.directions.decodeInput ?? document.directions.decoded) as Node | undefined;
	const decoded = document.directions.decoded as Node | undefined;
	if (reading === undefined || decoded === undefined) return [];
	return document.fixtures.accept.map((fixture, index) => ({
		input: newer(reading, fixture.input),
		normalized: newer(decoded, fixture.normalized ?? fixture.input),
		note: `newer writer of accept[${index}]`,
	}));
}
