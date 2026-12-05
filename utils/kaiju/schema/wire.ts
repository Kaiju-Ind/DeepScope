/**
 * Read stored and wire data without breaking when it changes.
 *
 * A strict object schema rejects any field it does not know. That is right for a typo in a config file. It is
 * wrong for a record that a newer program wrote: one new optional field and every older reader fails, so a
 * rolling deploy or a replay of old history breaks. This module gives contracts for stored and wire data three
 * tools:
 *
 * - `object()` keeps unknown fields instead of rejecting them.
 * - `versioned()` reads every known revision of a contract and migrates it to the latest one.
 * - `deprecated()` marks a field that is still read but no longer written.
 *
 * ```text
 *  stored record { revision: 1, url }          stored record { revision: 2, url, depth, note }
 *         │                                             │ (note: unknown to this reader)
 *         ▼                                             ▼
 *   revision 1 schema ──up()──► revision 2 schema ◄─────┘   keeps `note`, never fails on it
 *         │                         │
 *         └────────────► latest value { url, depth, note? }
 * ```
 *
 * The default policy of `@kaiju-ind/schema` objects does not change: untrusted input (HTTP bodies, CLI flags)
 * stays strict. Use this module for data your own programs write and read back.
 *
 * @example
 * ```ts
 * import * as schema from '@kaiju-ind/schema';
 * import * as wire from '@kaiju-ind/schema/wire';
 *
 * const Page = wire.versioned('example.page', [
 *   { revision: 1, schema: wire.object({ url: schema.string() }) },
 *   {
 *     revision: 2,
 *     schema: wire.object({ url: schema.string(), depth: schema.number() }),
 *     up: (page: { url: string }) => ({ ...page, depth: 0 }),
 *   },
 * ]);
 * console.log(Page.parse({ revision: 1, url: 'https://example.com' }).depth); // 0
 * ```
 *
 * @module
 */
import type { StandardJSONSchemaV1 } from '@standard-schema/spec';
import { object as authorObject } from './author.ts';
import type { ObjectReader, Shape } from './author.ts';
import { jsonSchema, type Reader } from './validation.ts';
import type { Output } from './types.ts';

/**
 * An object schema for stored or wire data. Unknown keys are preserved, so a reader built today still reads a
 * record that a newer writer extended.
 */
export function object<const Fields extends Shape>(fields: Fields): ObjectReader<Fields, 'preserve'> {
	return authorObject(fields, { unknownKeys: 'preserve' });
}

/** One revision of a contract, and how to reach it from the previous revision. */
export interface RevisionType<Previous = unknown, Next = unknown> {
	/** Revision number. Revisions start at 1 and grow by 1. */
	readonly revision: number;
	/** Schema of this revision's fields, without the `revision` field. */
	readonly schema: Reader<Next>;
	/** Pure migration from the previous revision's parsed value. Required for every revision after 1. */
	readonly up?: (previous: Previous) => Next;
}

/** Options of `versioned()`. */
export interface VersionedOptions {
	/**
	 * What to do with a revision newer than this reader knows. `read` (default) parses it with the latest schema,
	 * keeping unknown fields, so an old reader keeps working during a rolling deploy. `reject` throws.
	 */
	readonly forward?: 'read' | 'reject';
}

/** Output of the latest revision in a list. */
export type LatestOutput<Revisions extends readonly AnyRevision[]> = Revisions extends
	readonly [...unknown[], infer Last extends AnyRevision] ? Output<Last['schema']>
	: never;

// deno-lint-ignore no-explicit-any -- each revision's up() narrows its own previous type.
type AnyRevision = RevisionType<any, any>;

/** A contract that reads every known revision and writes the latest one. */
export interface VersionedType<Revisions extends readonly AnyRevision[]> {
	/** Stable contract identity, for logs and exported JSON Schema. */
	readonly id: string;
	/** Latest revision number. `encode` writes it. */
	readonly latest: number;
	/** Read a record of any known revision and migrate it to the latest. A missing `revision` means 1. */
	parse(input: unknown): LatestOutput<Revisions>;
	/** Write the latest revision, with its `revision` field. Deprecated fields are left out. */
	encode(value: LatestOutput<Revisions>): Record<string, unknown>;
	/** JSON Schema of each revision, for export to other languages. */
	jsonSchema(): readonly { readonly revision: number; readonly schema: Record<string, unknown> }[];
}

/** Thrown when a record's revision cannot be read. */
export class RevisionError extends TypeError {
	/** Contract identity. */
	readonly contract: string;
	/** Revision found in the record. */
	readonly revision: unknown;

	constructor(contract: string, revision: unknown, message: string) {
		super(message);
		this.name = 'RevisionError';
		this.contract = contract;
		this.revision = revision;
	}
}

/**
 * Define a versioned contract for stored or wire data.
 *
 * @param id Stable contract identity, such as `kaiju.crawl.operation`.
 * @param revisions Every published revision, oldest first. Never edit a published revision; add a new one.
 * @param options What to do with revisions newer than the latest one.
 * @throws {TypeError} When revisions are not numbered 1, 2, 3 and so on, or a later revision has no `up` step.
 */
export function versioned<const Revisions extends readonly [AnyRevision, ...AnyRevision[]]>(
	id: string,
	revisions: Revisions,
	options: VersionedOptions = {},
): VersionedType<Revisions> {
	revisions.forEach((entry, index) => {
		if (entry.revision !== index + 1) throw new TypeError(`${id}: revisions must be numbered from 1 without gaps.`);
		if (index > 0 && typeof entry.up !== 'function') {
			throw new TypeError(`${id}: revision ${entry.revision} needs up().`);
		}
	});
	const latest = revisions.length;
	const forward = options.forward ?? 'read';
	return Object.freeze({
		id,
		latest,
		parse(input: unknown): LatestOutput<Revisions> {
			if (typeof input !== 'object' || input === null || Array.isArray(input)) {
				throw new RevisionError(id, undefined, `${id}: expected an object.`);
			}
			const { revision = 1, ...fields } = input as Record<string, unknown>;
			if (!Number.isSafeInteger(revision) || (revision as number) < 1) {
				throw new RevisionError(id, revision, `${id}: revision must be a positive integer.`);
			}
			const found = revision as number;
			if (found > latest) {
				if (forward === 'reject') {
					throw new RevisionError(id, found, `${id}: revision ${found} is newer than ${latest}.`);
				}
				return revisions[latest - 1]!.schema.parse(fields) as LatestOutput<Revisions>;
			}
			let value: unknown = revisions[found - 1]!.schema.parse(fields);
			for (let index = found; index < latest; index++) {
				value = revisions[index]!.schema.parse(revisions[index]!.up!(value));
			}
			return value as LatestOutput<Revisions>;
		},
		encode(value: LatestOutput<Revisions>): Record<string, unknown> {
			const parsed = revisions[latest - 1]!.schema.parse(value) as Record<string, unknown>;
			const output: Record<string, unknown> = { revision: latest };
			for (const [key, field] of Object.entries(parsed)) {
				const marked = fieldDeprecations(revisions[latest - 1]!.schema)?.get(key);
				if (marked !== undefined && marked.write !== true) continue;
				output[key] = field;
			}
			return output;
		},
		jsonSchema() {
			return revisions.map((entry) => ({
				revision: entry.revision,
				schema: jsonSchema(entry.schema, 'output', { target: 'draft-2020-12' }),
			}));
		},
	});
}

/** Details of a deprecated field. */
export interface DeprecationType {
	/** Release or date since which the field is deprecated. */
	readonly since: string;
	/** Name of the field that replaces it, if any. */
	readonly use?: string;
	/** Keep writing the field during an expand-and-contract rename. Default false. */
	readonly write?: boolean;
}

const deprecations = new WeakMap<object, DeprecationType>();
const objectDeprecations = new WeakMap<object, Map<string, DeprecationType>>();

/**
 * Mark a field schema as deprecated. Readers still accept the field. `versioned().encode` leaves it out unless
 * `write: true`, which supports renaming a field over two releases.
 *
 * Use it inside `wire.object({ ... })`; then call `track()` on the object so `encode` can see the marks.
 */
export function deprecated<S extends Reader<unknown>>(definition: S, info: DeprecationType): S {
	deprecations.set(definition, Object.freeze({ ...info }));
	return definition;
}

/** Return the deprecation details of a field schema, if it was marked. */
export function deprecation(definition: Reader<unknown>): DeprecationType | undefined {
	return deprecations.get(definition);
}

/**
 * Build a tolerant object and remember which of its fields are deprecated.
 *
 * @example
 * ```ts
 * import * as schema from '@kaiju-ind/schema';
 * import * as wire from '@kaiju-ind/schema/wire';
 * const Page = wire.track({
 *   url: schema.string(),
 *   link: wire.deprecated(schema.optional(schema.string()), { since: '2026-12', use: 'url' }),
 * });
 * ```
 */
export function track<const Fields extends Shape>(fields: Fields): ObjectReader<Fields, 'preserve'> {
	const definition = object(fields);
	const marks = new Map<string, DeprecationType>();
	for (const [key, field] of Object.entries(fields)) {
		const info = deprecations.get(field);
		if (info !== undefined) marks.set(key, info);
	}
	if (marks.size > 0) objectDeprecations.set(definition, marks);
	return definition;
}

function fieldDeprecations(definition: Reader<unknown>): Map<string, DeprecationType> | undefined {
	return objectDeprecations.get(definition);
}

export type { StandardJSONSchemaV1 };
